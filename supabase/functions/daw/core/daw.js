/*
 * The DAW API: open a DAW project file, read it, change it, and get the file back.
 *
 *   const doc = await openProject(bytes);          // .als (Ableton Live) or .rpp (REAPER)
 *   doc.summary();                                 // tempo, tracks, effects, sends
 *   run(doc, "add_effect", { track: "2", effect: "reverb", mix: 25 });
 *   const edited = await doc.bytes();
 *
 * The same file runs in the cloud (the `daw` Edge Function, where the agent calls TOOLS)
 * and in the browser (demo mode), so it uses only what both have and imports nothing.
 * The page loads it from here, so no folder above it may start with "_": the site's Jekyll
 * deploy leaves those out.
 *
 * Files are edited as text, in place: only the values being changed are touched and every
 * other byte of the project stays as the DAW wrote it. When a change can't be made safely
 * it throws a DawError that says why, and the project is left as it was.
 */

export class DawError extends Error {}

export const MAX_FILE = 10 * 1024 * 1024; // as uploaded
const MAX_TEXT = 48 * 1024 * 1024; // unpacked: the cloud function has 256 MB and 2 s of CPU
export const EXTENSIONS = { ableton: "als", reaper: "rpp" };
export const DAW_NAMES = { ableton: "Ableton Live", reaper: "REAPER" };

const MIN_DB = -70;
const toDb = (gain) => (gain <= 0.00032 ? null : Math.round(200 * Math.log10(gain)) / 10); // null: silent
const toGain = (db) => (db <= MIN_DB ? 0 : 10 ** (db / 20));
const num = (n) => String(Number(n.toPrecision(10)));
const fail = (msg) => {
  throw new DawError(msg);
};

/* ---------------------------------------------------------------- Opening */

async function pipe(bytes, transform, limit = Infinity) {
  const reader = new Blob([bytes]).stream().pipeThrough(transform).getReader();
  const parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel().catch(() => {});
      fail("This project is too big to edit here (over 48 MB unpacked).");
    }
    parts.push(value);
  }
  return new Uint8Array(await new Blob(parts).arrayBuffer());
}

const decode = (bytes) => {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    fail("This file isn't saved as UTF-8 text, so it can't be edited without damaging it.");
  }
};

export async function openProject(bytes) {
  if (bytes.length > MAX_FILE) fail("This file is over 10 MB. Upload the project file itself, not the folder with its audio.");
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    let raw;
    try {
      raw = await pipe(bytes, new DecompressionStream("gzip"), MAX_TEXT);
    } catch (e) {
      if (e instanceof DawError) throw e;
      fail("This file is damaged: it can't be unpacked.");
    }
    return new AbletonProject(decode(raw));
  }
  const head = new TextDecoder().decode(bytes.subarray(0, 200));
  if (/^\uFEFF?\s*<REAPER_PROJECT\b/.test(head)) return new ReaperProject(decode(bytes));
  fail("That isn't a project file this can edit. Upload an Ableton Live set (.als) or a REAPER project (.rpp).");
}

/* ---------------------------------------------------------------- Ableton Live: gzipped XML */

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const unxml = (s) =>
  s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (all, hex, dec, name) =>
    hex ? String.fromCodePoint(parseInt(hex, 16)) : dec ? String.fromCodePoint(+dec) : (ENTITIES[name] ?? all)
  );
const toXml = (s) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]);

const ALS_TRACKS = { AudioTrack: "audio", MidiTrack: "midi", GroupTrack: "group", ReturnTrack: "return" };
// Device elements by effect, current ones first.
const ALS_EFFECTS = {
  reverb: ["Reverb", "Hybrid"],
  delay: ["Delay", "Echo", "PingPongDelay", "CrossDelay"],
  eq: ["Eq8", "ChannelEq", "FilterEQ3"],
  compressor: ["Compressor2", "GlueCompressor"],
  saturator: ["Saturator"],
  chorus: ["Chorus2", "Chorus"],
  limiter: ["Limiter"],
};
const ALS_LABELS = { Eq8: "EQ Eight", Compressor2: "Compressor", GlueCompressor: "Glue Compressor", Hybrid: "Hybrid Reverb", FilterEQ3: "EQ Three", ChannelEq: "Channel EQ", Chorus2: "Chorus-Ensemble", StereoGain: "Utility", AudioEffectGroupDevice: "Audio Effect Rack", InstrumentGroupDevice: "Instrument Rack", DrumGroupDevice: "Drum Rack", OriginalSimpler: "Simpler", MultiSampler: "Sampler", UltraAnalog: "Analog", InstrumentVector: "Wavetable" };
const ALS_MIX = ["MixDirect", "DryWet"];
const MIDI_EFFECT = /^(Midi\w+|MxDeviceMidiEffect)$/;

class AbletonProject {
  format = "ableton";

  constructor(xml) {
    this.x = xml;
    const root = this.x.indexOf("<Ableton");
    if (root < 0) fail("That isn't an Ableton Live set.");
    this.creator = /\sCreator="([^"]*)"/.exec(this.x.slice(root, root + 500))?.[1] || "Ableton Live";
    this.set(); // throws if the file isn't a Live set
    this.master();
  }

  #text = "";
  #seen = new Map(); // elements already found, by where they start, kept right by splice()
  get x() {
    return this.#text;
  }
  set x(text) {
    this.#text = text;
    this.#seen.clear();
  }

  bytes() {
    return pipe(new TextEncoder().encode(this.x), new CompressionStream("gzip"));
  }

  /* An element is where it starts and ends in the text. Elements are found by skipping from
     tag to tag, never by building a tree, so a large set stays cheap. Any edit moves what
     comes after it, so look elements up again after one. */
  at(i) {
    let el = this.#seen.get(i);
    if (!el) this.#seen.set(i, (el = this.read(i)));
    return el;
  }
  read(i) {
    const re = /<([\w.:-]+)((?:"[^"]*"|[^">])*)>/y;
    re.lastIndex = i;
    const m = re.exec(this.x);
    if (!m) fail("This set's XML can't be read.");
    const inner = re.lastIndex;
    if (m[2].endsWith("/")) return { tag: m[1], start: i, inner, close: inner, end: inner, empty: true };
    const close = this.closing(m[1], inner);
    return { tag: m[1], start: i, inner, close, end: close + m[1].length + 3, empty: false };
  }
  closing(tag, from) {
    const shut = `</${tag}>`;
    const open = `<${tag}`;
    let depth = 1;
    let pos = from;
    for (let close; (close = this.x.indexOf(shut, pos)) >= 0; pos = close + shut.length) {
      // Only look for nested ones up to here: to the end of the file each time is slow.
      const span = this.x.slice(pos, close);
      for (let i = span.indexOf(open); i >= 0; i = span.indexOf(open, i + open.length))
        if (/[\s/>]/.test(span[i + open.length]) && span[span.indexOf(">", i) - 1] !== "/") depth++;
      if (--depth === 0) return close;
    }
    return fail("This set's XML is cut short.");
  }
  *kids(el) {
    let i = this.x.indexOf("<", el.inner);
    while (i >= 0 && i < el.close) {
      const kid = this.at(i);
      yield kid;
      i = this.x.indexOf("<", kid.end);
    }
  }
  child(el, ...path) {
    for (const tag of path) {
      let found = null;
      for (const k of el ? this.kids(el) : []) if (k.tag === tag) { found = k; break; }
      el = found;
    }
    return el;
  }
  attr(el, name) {
    const m = el && new RegExp(`\\s${name}="([^"]*)"`).exec(this.x.slice(el.start, el.inner));
    return m ? unxml(m[1]) : null;
  }
  value = (el, ...path) => this.attr(this.child(el, ...path), "Value");
  splice(start, end, text) {
    // Keep what's already been found, moved to where it is now: finding it again in a large
    // set, for every edit, is what would run the cloud function out of CPU.
    const by = text.length - (end - start);
    const moved = new Map();
    for (const el of this.#seen.values()) {
      if (el.start >= end) moved.set(el.start + by, { ...el, start: el.start + by, inner: el.inner + by, close: el.close + by, end: el.end + by });
      else if (el.end <= start) moved.set(el.start, el);
      else if (el.start <= start && el.end >= end && !(el.start === start && el.end === end))
        moved.set(el.start, { ...el, inner: el.inner > start ? el.inner + by : el.inner, close: el.close >= end ? el.close + by : el.close, end: el.end + by });
    }
    this.x = this.x.slice(0, start) + text + this.x.slice(end);
    this.#seen = moved;
  }
  setValue(el, value) {
    if (!el) fail("This set doesn't have that setting where it was expected.");
    const m = /\sValue="([^"]*)"/.exec(this.x.slice(el.start, el.inner));
    if (!m) fail("This set doesn't have that setting where it was expected.");
    const from = el.start + m.index + m[0].length - 1 - m[1].length;
    this.splice(from, from + m[1].length, toXml(String(value)));
  }

  set() {
    return this.child(this.at(this.x.indexOf("<Ableton")), "LiveSet") || fail("That isn't an Ableton Live set.");
  }
  master() {
    const set = this.set();
    return this.child(set, "MainTrack") || this.child(set, "MasterTrack") || fail("This Live set has no main track.");
  }
  tracks() {
    const list = this.child(this.set(), "Tracks");
    return list ? [...this.kids(list)].filter((t) => ALS_TRACKS[t.tag]) : [];
  }
  track(id) {
    if (id === "master") return this.master();
    return this.tracks().find((t) => this.attr(t, "Id") === id) || fail(`There's no track with id "${id}".`);
  }
  trackName(t) {
    return this.value(t, "Name", "EffectiveName") || this.value(t, "Name", "UserName") || "Untitled";
  }
  mixer = (t) => this.child(t, "DeviceChain", "Mixer");
  chain = (t) => this.child(t, "DeviceChain", "DeviceChain", "Devices");
  devices(t) {
    const list = this.chain(t);
    return list ? [...this.kids(list)] : [];
  }
  device(t, index) {
    return this.devices(t)[index - 1] || fail(`That track has no effect number ${index}.`);
  }
  deviceName(d) {
    const own = this.value(d, "UserName");
    if (own) return own;
    const desc = this.child(d, "PluginDesc");
    for (const info of desc ? this.kids(desc) : []) {
      const name = this.value(info, "PlugName") || this.value(info, "Name");
      if (name) return name;
    }
    return ALS_LABELS[d.tag] || d.tag;
  }

  /* Automation: an envelope names what it drives by the id of its AutomationTarget. */
  envelope(param) {
    const id = this.attr(this.child(param, "AutomationTarget"), "Id");
    return id === null ? -1 : this.x.indexOf(`<PointeeId Value="${id}"`);
  }
  automatedNote(param) {
    return this.envelope(param) < 0 ? "" : " This setting is automated in the set, so Live will follow the automation where there is any.";
  }

  summary() {
    const tracks = this.tracks();
    const returns = tracks.filter((t) => t.tag === "ReturnTrack");
    const describe = (t, id, type) => {
      const m = this.mixer(t);
      const sends = this.child(m, "Sends");
      const out = {
        id,
        name: id === "master" ? "Master" : this.trackName(t),
        type,
        volume_db: toDb(Number(this.value(m, "Volume", "Manual") ?? 1)),
        pan: Math.round(Number(this.value(m, "Pan", "Manual") ?? 0) * 100),
        muted: this.value(m, "Speaker", "Manual") === "false",
        effects: this.devices(t).map((d, i) => ({ number: i + 1, name: this.deviceName(d), on: this.value(d, "On", "Manual") !== "false" })),
      };
      if (sends && id !== "master")
        out.sends = [...this.kids(sends)].flatMap((s, i) => (returns[i] ? [{ to: this.attr(returns[i], "Id"), name: this.trackName(returns[i]), db: toDb(Number(this.value(s, "Send", "Manual") ?? 0)) }] : []));
      return out;
    };
    return {
      daw: this.creator,
      format: this.format,
      tempo: Number(this.value(this.mixer(this.master()), "Tempo", "Manual")) || null,
      tracks: [...tracks.map((t) => describe(t, this.attr(t, "Id"), ALS_TRACKS[t.tag])), describe(this.master(), "master", "master")],
      can_add: Object.keys(ALS_EFFECTS).filter((e) => this.donor(e)),
    };
  }

  set_tempo({ bpm }) {
    const tempo = () => this.child(this.mixer(this.master()), "Tempo");
    // Live also keeps the tempo as an envelope, which is what it plays from.
    const env = this.envelope(tempo());
    if (env >= 0) {
      const events = this.at(this.x.indexOf("<Events", env));
      const points = [...this.kids(events)];
      if (points.length > 1) fail("This song's tempo is automated. Change it in Live, so the automation isn't lost.");
      if (points.length) this.setValue(points[0], num(bpm));
    }
    this.setValue(this.child(tempo(), "Manual"), num(bpm));
    return `Tempo set to ${bpm} BPM.`;
  }
  set_volume({ track, db }) {
    const param = () => this.child(this.mixer(this.track(track)), "Volume");
    if (db > 6) fail("Live's faders go up to +6 dB.");
    this.setValue(this.child(param(), "Manual"), num(Math.max(toGain(db), 0.0003162277571)));
    return `Volume set to ${db <= MIN_DB ? "silent" : `${db} dB`}.${this.automatedNote(param())}`;
  }
  set_pan({ track, pan }) {
    const param = () => this.child(this.mixer(this.track(track)), "Pan");
    this.setValue(this.child(param(), "Manual"), num(pan / 100));
    return `Pan set to ${pan}.${this.automatedNote(param())}`;
  }
  set_mute({ track, muted }) {
    if (track === "master") fail("The master track can't be muted.");
    const param = () => this.child(this.mixer(this.track(track)), "Speaker");
    this.setValue(this.child(param(), "Manual"), !muted);
    return `Track ${muted ? "muted" : "unmuted"}.${this.automatedNote(param())}`;
  }
  rename_track({ track, name }) {
    if (track === "master") fail("The master track can't be renamed.");
    for (const field of ["UserName", "EffectiveName"]) this.setValue(this.child(this.track(track), "Name", field), name);
    return `Track renamed to "${name}".`;
  }
  set_send({ track, to, db }) {
    const at = this.tracks().filter((t) => t.tag === "ReturnTrack").findIndex((t) => this.attr(t, "Id") === to);
    const param = () => {
      const sends = this.child(this.mixer(this.track(track)), "Sends");
      return this.child(sends && [...this.kids(sends)][at], "Send");
    };
    if (at < 0 || !param()) fail("That track has no send to that return track.");
    if (db > 0) fail("Live's sends go up to 0 dB.");
    this.setValue(this.child(param(), "Manual"), num(Math.max(toGain(db), 0.0003162277571)));
    return `Send set to ${db <= MIN_DB ? "off" : `${db} dB`}.${this.automatedNote(param())}`;
  }

  /* A device already in this set to copy. A Live device is a long list of settings that
     differs between Live versions, and Live won't open a set where one is wrong, so a new
     device is always a copy of one this very version of Live wrote. */
  donor(effect) {
    for (const tag of ALS_EFFECTS[effect] || []) {
      for (const t of [...this.tracks(), this.master()]) {
        const d = this.devices(t).find((d) => d.tag === tag);
        if (d) return { device: d, from: t.tag === "MasterTrack" || t.tag === "MainTrack" ? "Master" : this.trackName(t) };
      }
    }
    return null;
  }
  add_effect({ track, effect, mix }) {
    const t = this.track(track);
    if (!ALS_EFFECTS[effect]) fail(`"${effect}" can't be added to a Live set.`);
    if (t.tag === "MidiTrack" && !this.devices(t).some((d) => !MIDI_EFFECT.test(d.tag)))
      fail("That MIDI track has no instrument, so Live can't put an audio effect on it.");
    const donor = this.donor(effect);
    if (!donor)
      fail(`This set has no ${effect} anywhere to copy. Live's devices differ between versions, so a new one is always copied from one in the set: put a ${effect} on any track in Live once (a return track is fine), save, and upload it again.`);
    const list = this.chain(t) || fail("That track has no device chain.");

    let copy = this.x.slice(donor.device.start, donor.device.end);
    // Everything automatable needs an id of its own, from the set's counter.
    const counter = this.child(this.set(), "NextPointeeId");
    let next = Number(this.attr(counter, "Value"));
    if (!Number.isSafeInteger(next) || next <= 0) fail("This set's id counter can't be read, so nothing can be added to it.");
    const fresh = new Map();
    copy = copy.replace(/<([\w]*(?:Target|Pointee)[\w.]*) Id="(\d+)"/g, (_, tag, id) => {
      if (!fresh.has(id)) fresh.set(id, next++);
      return `<${tag} Id="${fresh.get(id)}"`;
    });
    copy = copy.replace(/<KeyMidi>[\s\S]*?<\/KeyMidi>\s*/g, ""); // the original's MIDI mappings stay its own
    const id = Math.max(-1, ...this.devices(t).map((d) => Number(this.attr(d, "Id")) || 0)) + 1;
    copy = copy.replace(/^<([\w.]+)(?:\s+Id="\d*")?/, `<$1 Id="${id}"`);

    // The counter first or last, whichever is later in the file, so positions hold.
    const insert = () => {
      const l = this.chain(this.track(track));
      if (l.empty) this.splice(l.start, l.end, `<Devices>${copy}</Devices>`);
      else this.splice(l.close, l.close, copy);
    };
    insert();
    this.setValue(this.child(this.set(), "NextPointeeId"), next);

    const number = this.devices(this.track(track)).length;
    const added = () => this.device(this.track(track), number);
    const on = this.child(added(), "On", "Manual");
    if (on) this.setValue(on, "true");
    const amount = mix ?? (["reverb", "delay"].includes(effect) ? 25 : 100);
    const hasMix = !!this.mixParam(added());
    if (hasMix) this.setValue(this.child(this.mixParam(added()), "Manual"), num(amount / 100));
    return `Added ${this.deviceName(added())} as effect ${number}${hasMix ? ` at ${amount}% mix` : ""}, copied from "${donor.from}" with that one's other settings.`;
  }
  mixParam(d) {
    for (const name of ALS_MIX) {
      const p = this.child(d, name);
      if (this.child(p, "Manual")) return p;
    }
    return null;
  }
  set_effect_on({ track, effect_number, on }) {
    this.setValue(this.child(this.device(this.track(track), effect_number), "On", "Manual"), on);
    return `Effect ${effect_number} turned ${on ? "on" : "off"}.`;
  }
  remove_effect({ track, effect_number }) {
    const d = this.device(this.track(track), effect_number);
    const name = this.deviceName(d);
    for (const [, id] of this.x.slice(d.start, d.end).matchAll(/<AutomationTarget Id="(\d+)"/g))
      if (this.x.includes(`<PointeeId Value="${id}"`)) fail(`${name} has automation, so removing it here could damage the set. Turn it off instead.`);
    this.splice(d.start, d.end, "");
    return `Removed ${name}.`;
  }
  params(d) {
    const out = [];
    for (const p of this.kids(d)) {
      const value = p.tag === "On" ? null : this.value(p, "Manual");
      if (value === null) continue;
      const range = this.child(p, "MidiControllerRange");
      const [min, max] = [this.value(range, "Min"), this.value(range, "Max")];
      if (value === "true" || value === "false") out.push({ name: p.tag, value: value === "true" ? 1 : 0, min: 0, max: 1, toggle: true });
      else if (min !== null && max !== null) out.push({ name: p.tag, value: Number(value), min: Number(min), max: Number(max) });
    }
    return out;
  }
  get_effect({ track, effect_number }) {
    const d = this.device(this.track(track), effect_number);
    const mix = this.mixParam(d);
    return {
      name: this.deviceName(d),
      settings: [...(mix ? [{ name: "mix", value: Math.round(Number(this.value(mix, "Manual")) * 100), min: 0, max: 100 }] : []), ...this.params(d)],
      units: "mix is percent. The others are as Live stores them: times are usually milliseconds, frequencies Hz, amounts 0 to 1, gains linear.",
    };
  }
  set_effect_setting({ track, effect_number, setting, value }) {
    const d = () => this.device(this.track(track), effect_number);
    if (setting === "mix") {
      if (!this.mixParam(d())) fail("That effect has no dry/wet mix.");
      if (value < 0 || value > 100) fail("Mix goes from 0 to 100.");
      this.setValue(this.child(this.mixParam(d()), "Manual"), num(value / 100));
      return `Mix set to ${value}%.${this.automatedNote(this.mixParam(d()))}`;
    }
    const p = this.params(d()).find((p) => p.name === setting) || fail(`That effect has no setting "${setting}" that can be changed here.`);
    if (value < p.min || value > p.max) fail(`${setting} goes from ${p.min} to ${p.max}.`);
    if (p.toggle && value !== 0 && value !== 1) fail(`${setting} is 0 (off) or 1 (on).`);
    this.setValue(this.child(d(), setting, "Manual"), p.toggle ? value === 1 : num(value));
    return `${setting} set to ${value}.${this.automatedNote(this.child(d(), setting))}`;
  }
}

/* ---------------------------------------------------------------- REAPER: text, one setting a line */

// REAPER's own plugins, by the id REAPER finds them with.
const RPP_EFFECTS = {
  reverb: `<VST "VST: ReaVerbate (Cockos)" reaverbate.dll 0 "" 1920361016<56535472766238726561766572626174> ""`,
  delay: `<VST "VST: ReaDelay (Cockos)" readelay.dll 0 "" 1919247468<5653547265646C72656164656C617900> ""`,
  eq: `<VST "VST: ReaEQ (Cockos)" reaeq.dll 0 "" 1919247729<56535472656571726561657100000000> ""`,
  compressor: `<VST "VST: ReaComp (Cockos)" reacomp.dll 0 "" 1919247213<5653547265636D726561636F6D700000> ""`,
};
const words = (line) => (line.trim().match(/"[^"]*"|'[^']*'|`[^`]*`|\S+/g) || []).map((w) => (/^(["'`]).*\1$/.test(w) && w.length > 1 ? w.slice(1, -1) : w));
const quote = (s) => (!s.includes('"') ? `"${s}"` : !s.includes("'") ? `'${s}'` : `\`${s.replaceAll("`", "'")}\``);

class ReaperProject {
  format = "reaper";

  constructor(text) {
    this.eol = text.includes("\r\n") ? "\r\n" : "\n";
    this.lines = text.split(this.eol);
    let depth = 0;
    for (const l of this.lines) {
      const s = l.trimStart();
      if (s[0] === "<") depth++;
      else if (s.trimEnd() === ">") depth--;
    }
    if (depth !== 0) fail("This REAPER project is cut short or damaged.");
    this.version = words(this.lines[0])[2] || "";
  }

  async bytes() {
    return new TextEncoder().encode(this.lines.join(this.eol));
  }

  /* A block is the lines from "<NAME" to its ">". */
  end(i) {
    let depth = 0;
    for (let j = i; j < this.lines.length; j++) {
      const s = this.lines[j].trim();
      if (s[0] === "<") depth++;
      else if (s === ">" && --depth === 0) return j;
    }
    return fail("This REAPER project is cut short or damaged.");
  }
  *inside(i) {
    const end = this.end(i);
    for (let j = i + 1; j < end; j++) {
      const s = this.lines[j].trim();
      yield { line: j, key: words(s)[0] || "" };
      if (s[0] === "<") j = this.end(j);
    }
  }
  find(block, key) {
    for (const l of this.inside(block)) if (l.key === key) return l.line;
    return -1;
  }
  fields = (line) => (line < 0 ? [] : words(this.lines[line]).slice(1));
  setField(line, n, value) {
    const indent = /^\s*/.exec(this.lines[line])[0];
    let i = -1;
    this.lines[line] = indent + this.lines[line].trim().replace(/"[^"]*"|'[^']*'|`[^`]*`|\S+/g, (w) => (i++ === n ? value : w));
  }
  trackStarts() {
    return [...this.inside(0)].filter((l) => l.key === "<TRACK").map((l) => l.line);
  }
  track(id) {
    const at = /^\d+$/.test(id) ? this.trackStarts()[Number(id) - 1] : undefined;
    return at ?? fail(`There's no track with id "${id}".`);
  }
  chainLine = (track) => (track === "master" ? this.find(0, "<MASTERFXLIST") : this.find(this.track(track), "<FXCHAIN"));

  /* Effects in a chain: each runs from its BYPASS line to the next one's. */
  effects(track) {
    const chain = this.chainLine(track);
    if (chain < 0) return [];
    const out = [];
    for (const l of this.inside(chain)) {
      if (l.key === "BYPASS") out.push({ start: l.line, plugin: -1, wet: -1 });
      const fx = out.at(-1);
      if (!fx) continue;
      if (l.key[0] === "<" && fx.plugin < 0) fx.plugin = l.line;
      if (l.key === "WET") fx.wet = l.line;
    }
    const end = this.end(chain);
    out.forEach((fx, i) => {
      fx.end = out[i + 1]?.start ?? end;
      const w = fx.plugin < 0 ? [] : words(this.lines[fx.plugin]);
      fx.name = (w[0] === "<VST" ? w[4] : w[2]) || (w[1] || w[0]?.slice(1) || "Effect").replace(/^\w+: /, "").replace(/ \(Cockos\)$/, "");
      fx.on = this.fields(fx.start)[0] !== "1";
      fx.mix = fx.wet < 0 ? 100 : Math.round(Number(this.fields(fx.wet)[0]) * 100);
    });
    return out;
  }
  effect(track, n) {
    return this.effects(track)[n - 1] || fail(`That track has no effect number ${n}.`);
  }

  summary() {
    const starts = this.trackStarts();
    const name = (t, i) => this.fields(this.find(t, "NAME"))[0] || `Track ${i + 1}`;
    const names = starts.map(name);
    const sends = starts.map(() => []);
    starts.forEach((t, i) => {
      for (const l of this.inside(t))
        if (l.key === "AUXRECV") {
          const f = this.fields(l.line);
          sends[Number(f[0])]?.push({ to: String(i + 1), name: names[i], db: toDb(Number(f[2])) });
        }
    });
    const effects = (track) => this.effects(track).map((fx, i) => ({ number: i + 1, name: fx.name, on: fx.on }));
    const level = (f) => ({ volume_db: toDb(Number(f[0] ?? 1)), pan: Math.round(Number(f[1] ?? 0) * 100) });
    const master = this.fields(this.find(0, "MASTER_VOLUME"));
    return {
      daw: `REAPER ${this.version.split("/")[0]}`.trim(),
      format: this.format,
      tempo: Number(this.fields(this.find(0, "TEMPO"))[0]) || null,
      tracks: [
        ...starts.map((t, i) => ({
          id: String(i + 1),
          name: names[i],
          type: "track",
          ...level(this.fields(this.find(t, "VOLPAN"))),
          muted: Number(this.fields(this.find(t, "MUTESOLO"))[0] || 0) === 1,
          effects: effects(String(i + 1)),
          sends: sends[i],
        })),
        { id: "master", name: "Master", type: "master", ...level(master), muted: false, effects: effects("master") },
      ],
      can_add: Object.keys(RPP_EFFECTS),
    };
  }

  need(line) {
    return line >= 0 ? line : fail("This project doesn't have that setting where it was expected.");
  }
  automatedNote(track, ...envelopes) {
    if (track === "master") return "";
    const t = this.track(track);
    const on = envelopes.some((e) => {
      const at = this.find(t, `<${e}`);
      return at >= 0 && this.fields(this.find(at, "ACT"))[0] !== "0" && this.find(at, "PT") >= 0;
    });
    return on ? " This setting is also automated in the project, and the automation still applies." : "";
  }
  set_tempo({ bpm }) {
    const env = this.find(0, "<TEMPOENVEX");
    if (env >= 0 && this.find(env, "PT") >= 0) fail("This project has tempo markers. Change the tempo in REAPER, so they aren't lost.");
    this.setField(this.need(this.find(0, "TEMPO")), 0, num(bpm));
    const items = this.trackStarts().some((t) => this.find(t, "<ITEM") >= 0);
    return `Tempo set to ${bpm} BPM.${items ? " The items already on the timeline stay at the same times in seconds, so they may no longer line up with the grid." : ""}`;
  }
  levelLine = (track) => this.need(track === "master" ? this.find(0, "MASTER_VOLUME") : this.find(this.track(track), "VOLPAN"));
  set_volume({ track, db }) {
    this.setField(this.levelLine(track), 0, num(toGain(db)));
    return `Volume set to ${db <= MIN_DB ? "silent" : `${db} dB`}.${this.automatedNote(track, "VOLENV", "VOLENV2")}`;
  }
  set_pan({ track, pan }) {
    this.setField(this.levelLine(track), 1, num(pan / 100));
    return `Pan set to ${pan}.${this.automatedNote(track, "PANENV", "PANENV2")}`;
  }
  set_mute({ track, muted }) {
    if (track === "master") fail("The master track can't be muted here.");
    this.setField(this.need(this.find(this.track(track), "MUTESOLO")), 0, muted ? "1" : "0");
    return `Track ${muted ? "muted" : "unmuted"}.${this.automatedNote(track, "MUTEENV")}`;
  }
  rename_track({ track, name }) {
    if (track === "master") fail("The master track can't be renamed.");
    this.setField(this.need(this.find(this.track(track), "NAME")), 0, quote(name));
    return `Track renamed to "${name}".`;
  }
  set_send({ track, to, db }) {
    this.track(track);
    for (const l of this.inside(this.track(to)))
      if (l.key === "AUXRECV" && Number(this.fields(l.line)[0]) === Number(track) - 1) {
        this.setField(l.line, 2, num(toGain(db)));
        return `Send set to ${db <= MIN_DB ? "off" : `${db} dB`}.`;
      }
    return fail("That track has no send to that track.");
  }

  add_effect({ track, effect, mix }) {
    const plugin = RPP_EFFECTS[effect] || fail(`"${effect}" can't be added to a REAPER project here. These can: ${Object.keys(RPP_EFFECTS).join(", ")}.`);
    const amount = mix ?? (["reverb", "delay"].includes(effect) ? 25 : 100);
    if (track !== "master") this.track(track);
    let chain = this.chainLine(track);
    if (chain < 0) {
      const master = track === "master";
      const owner = master ? 0 : this.track(track);
      const next = [...this.inside(owner)].find((l) => l.key === (master ? "<TRACK" : "<ITEM"));
      chain = next ? next.line : this.end(owner);
      const pad = master ? "  " : "    ";
      this.lines.splice(chain, 0, `${pad}<${master ? "MASTERFXLIST" : "FXCHAIN"}`, `${pad}  SHOW 0`, `${pad}  LASTSEL 0`, `${pad}  DOCKED 0`, `${pad}>`);
    }
    const end = this.end(chain);
    const pad = /^\s*/.exec(this.lines[chain])[0] + "  ";
    const id = crypto.randomUUID().toUpperCase();
    this.lines.splice(end, 0, ...["BYPASS 0 0 0", plugin, ">", "FLOATPOS 0 0 0 0", `FXID {${id}}`, ...(amount === 100 ? [] : [`WET ${num(amount / 100)} 0`]), "WAK 0 0"].map((l) => pad + l));
    const added = this.effects(track);
    const off = track !== "master" && this.fields(this.find(this.track(track), "FX"))[0] === "0";
    return `Added ${added.at(-1).name} as effect ${added.length} at ${amount}% mix, with REAPER's default settings.${off ? " This track's whole effects chain is switched off in REAPER, so it won't be heard until that's turned on." : ""}`;
  }
  set_effect_on({ track, effect_number, on }) {
    this.setField(this.effect(track, effect_number).start, 0, on ? "0" : "1");
    return `Effect ${effect_number} turned ${on ? "on" : "off"}.`;
  }
  remove_effect({ track, effect_number }) {
    const fx = this.effect(track, effect_number);
    this.lines.splice(fx.start, fx.end - fx.start);
    return `Removed ${fx.name}.`;
  }
  get_effect({ track, effect_number }) {
    const fx = this.effect(track, effect_number);
    return { name: fx.name, settings: [{ name: "mix", value: fx.mix, min: 0, max: 100 }], units: "mix is percent. REAPER stores a plugin's other settings in the plugin's own format, so only the mix can be changed here." };
  }
  set_effect_setting({ track, effect_number, setting, value }) {
    if (setting !== "mix") fail("In a REAPER project only an effect's mix can be changed here.");
    if (value < 0 || value > 100) fail("Mix goes from 0 to 100.");
    const fx = this.effect(track, effect_number);
    if (fx.wet >= 0) this.setField(fx.wet, 0, num(value / 100));
    else {
      const after = fx.plugin < 0 ? fx.start : this.end(fx.plugin);
      this.lines.splice(after + 1, 0, `${/^\s*/.exec(this.lines[fx.start])[0]}WET ${num(value / 100)} 0`);
    }
    return `Mix set to ${value}%.`;
  }
}

/* ---------------------------------------------------------------- The functions, as the agent sees them */

const track = { type: "string", description: 'The track\'s id from get_project, or "master".' };
const effect_number = { type: "integer", minimum: 1, description: "The effect's number on that track, from get_project." };
const tool = (name, description, properties = {}, optional = []) => ({
  name,
  description,
  input_schema: { type: "object", properties, required: Object.keys(properties).filter((k) => !optional.includes(k)), additionalProperties: false },
});

export const TOOLS = [
  tool("get_project", "Read the project as it is now: tempo, every track with its volume, pan, mute, effects and sends, and which effects can be added (can_add)."),
  tool("set_tempo", "Set the project's tempo.", { bpm: { type: "number", minimum: 20, maximum: 999 } }),
  tool("set_volume", "Set a track's fader in dB. 0 is unity; -70 is silent.", { track, db: { type: "number", minimum: -70, maximum: 12 } }),
  tool("set_pan", "Set a track's pan: -100 is hard left, 0 centre, 100 hard right.", { track, pan: { type: "number", minimum: -100, maximum: 100 } }),
  tool("set_mute", "Mute or unmute a track.", { track, muted: { type: "boolean" } }),
  tool("rename_track", "Rename a track.", { track, name: { type: "string", minLength: 1, maxLength: 100 } }),
  tool("set_send", "Set how much of a track goes to a return track it already sends to, in dB. -70 is off.", { track, to: { type: "string", description: "The id of the track it sends to." }, db: { type: "number", minimum: -70, maximum: 12 } }),
  tool(
    "add_effect",
    "Add an effect at the end of a track's chain. mix is dry/wet in percent; left out, reverb and delay get 25 and the rest 100.",
    { track, effect: { type: "string", enum: Object.keys(ALS_EFFECTS), description: "One of the project's can_add." }, mix: { type: "number", minimum: 0, maximum: 100 } },
    ["mix"]
  ),
  tool("get_effect", "Read one effect's settings, with the range each accepts.", { track, effect_number }),
  tool("set_effect_setting", 'Change one setting of an effect: "mix" (percent), or a name from get_effect, within its range.', { track, effect_number, setting: { type: "string" }, value: { type: "number" } }),
  tool("set_effect_on", "Turn an effect on or off without removing it.", { track, effect_number, on: { type: "boolean" } }),
  tool("remove_effect", "Remove an effect. The effects after it move up one number.", { track, effect_number }),
];
const READS = new Set(["get_project", "get_effect"]);

function check(schema, input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) fail("The input has to be an object.");
  for (const k of schema.required) if (input[k] === undefined) fail(`"${k}" is missing.`);
  for (const [k, v] of Object.entries(input)) {
    const p = Object.hasOwn(schema.properties, k) ? schema.properties[k] : fail(`There's no "${k}" here.`);
    const ok = p.type === "integer" ? Number.isInteger(v) : p.type === "number" ? Number.isFinite(v) : typeof v === p.type;
    if (!ok) fail(`"${k}" has to be a ${p.type}.`);
    if (p.enum && !p.enum.includes(v)) fail(`"${k}" has to be one of: ${p.enum.join(", ")}.`);
    if (v < p.minimum || v > p.maximum) fail(`"${k}" goes from ${p.minimum} to ${p.maximum ?? "any number"}.`);
    if (p.type === "string" && (v.length < (p.minLength ?? 0) || v.length > (p.maxLength ?? 200) || /[\u0000-\u001f]/.test(v))) fail(`"${k}" isn't usable text.`);
  }
}

/* Call one function. Returns { result, changed }; throws a DawError with the project untouched. */
export function run(doc, name, input = {}) {
  const t = TOOLS.find((t) => t.name === name) || fail(`There's no function called "${name}".`);
  check(t.input_schema, input);
  if (name === "get_project") return { result: doc.summary(), changed: false };
  const before = doc.format === "ableton" ? doc.x : [...doc.lines];
  try {
    return { result: doc[name](input), changed: !READS.has(name) };
  } catch (e) {
    if (doc.format === "ableton") doc.x = before;
    else doc.lines = before;
    throw e;
  }
}
