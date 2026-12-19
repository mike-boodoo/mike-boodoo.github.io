/*
 * The web mixer: a browser in a farwire session.
 *
 * The session logic is farwire's own Rust code compiled to WebAssembly (pkg/, built
 * from farwire-macos/web). This file connects it to the relay over a WebSocket, plays
 * the session's channels through Web Audio, and draws the mixer.
 *
 *  - Join with an invite link (in at once) or a short code (knock; the host lets you in).
 *  - Or start a session here, claim a code, and let people in.
 *  - Channels from every DAW in the session, with their takes on a timeline.
 *  - Local mix: fader, pan, mute, solo per channel, master fader. Only you hear it.
 *  - Shared: effects (gain, low-pass, high-pass) and the print level, signed by you and
 *    applied in every DAW in the session.
 *  - Live: a take being recorded plays as it arrives (without shared effects until it
 *    ends), then the lossless take replaces it on the timeline.
 *  - Export the mix, or each channel as a stem, as 24-bit WAV.
 */
import init, * as fw from "./pkg/farwire_web.js";
import { mountShell, esc, toast } from "/assets/shell.js";
import { RELAY } from "/assets/config.js";

mountShell();
await init();

const $ = (id) => document.getElementById(id);
const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
const unhex = (s) => new Uint8Array(s.match(/../g).map((x) => parseInt(x, 16)));
const dbToLin = (db) => Math.pow(10, db / 20);
const fmtTime = (s) => {
  s = Math.max(0, s);
  const m = Math.floor(s / 60);
  return `${m}:${(s - m * 60).toFixed(3).padStart(6, "0")}`;
};
const concat = (a, b) => {
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
};

/* ------------------------------------------------------------------ identity, name */

function identity() {
  let h = localStorage.getItem("farwire-web-identity");
  if (!h || !/^[0-9a-f]{64}$/.test(h)) {
    h = hex(fw.newIdentity());
    localStorage.setItem("farwire-web-identity", h);
  }
  return unhex(h);
}
const nameInput = $("nameInput");
nameInput.value = localStorage.getItem("farwire-web-name") || "";
nameInput.oninput = () => localStorage.setItem("farwire-web-name", nameInput.value.trim());
const myName = () => nameInput.value.trim() || "Engineer";

const relayInput = $("relayInput");
relayInput.value = localStorage.getItem("farwire-web-relay") || RELAY;
relayInput.onchange = () => localStorage.setItem("farwire-web-relay", relayInput.value.trim());

/* ------------------------------------------------------------------ relay connections */

function wsUrl(relay) {
  const url = fw.websocketUrl(relay);
  if (!url) throw new Error(`A browser can't reach ${relay}: it needs a relay with a wss:// address. Ask the host to choose "Anyone (internet)" in the plugin's development environment, or a wss:// relay.`);
  return url;
}

function connectMsg(text, kind = "info") {
  const el = $("connectMsg");
  el.hidden = !text;
  el.className = `banner ${kind}`;
  el.textContent = text || "";
}

/** One request, one answer: a short-code lookup or claim. */
function oneShot(relay, frame) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl(relay));
    ws.binaryType = "arraybuffer";
    let buf = new Uint8Array(0);
    let done = false;
    const slow = setTimeout(() => !done && connectMsg("Waking up the relay. On the free plan this can take up to a minute…"), 3000);
    const finish = (f, v) => {
      if (done) return;
      done = true;
      clearTimeout(slow);
      try { ws.close(); } catch {}
      f(v);
    };
    ws.onopen = () => ws.send(frame);
    ws.onmessage = (e) => {
      buf = concat(buf, new Uint8Array(e.data));
      const r = JSON.parse(fw.parseReply(buf));
      if (Object.keys(r).length) finish(resolve, r);
    };
    ws.onerror = () => finish(reject, new Error(`Couldn't reach the relay at ${relay}.`));
    ws.onclose = () => finish(reject, new Error(`The relay at ${relay} closed the connection.`));
    setTimeout(() => finish(reject, new Error("The relay didn't answer in time.")), 90000);
  });
}

/** The session's connection: reconnects by itself, resending what this browser authored. */
class Link {
  constructor(session, onState) {
    this.session = session;
    this.onState = onState;
    this.ws = null;
    this.backoff = 1000;
    this.closed = false;
    this.open();
  }
  open() {
    if (this.closed) return;
    this.onState("connecting");
    let ws;
    try {
      ws = new WebSocket(wsUrl(this.session.relay));
    } catch (e) {
      this.onState("error", e.message);
      return;
    }
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    const slow = setTimeout(() => ws.readyState === 0 && this.onState("waking"), 3000);
    ws.onopen = () => {
      clearTimeout(slow);
      this.backoff = 1000;
      ws.send(this.session.onConnected());
      this.onState("connected");
    };
    ws.onmessage = (e) => {
      if (!this.session.receive(new Uint8Array(e.data))) ws.close();
    };
    ws.onclose = () => {
      clearTimeout(slow);
      if (this.ws !== ws || this.closed) return;
      this.ws = null;
      this.onState("offline");
      setTimeout(() => this.open(), this.backoff);
      this.backoff = Math.min(this.backoff * 2, 15000);
    };
  }
  /** Sends now if connected; false if not. */
  send(bytes) {
    if (!this.ws || this.ws.readyState !== 1) return false;
    this.ws.send(bytes);
    return true;
  }
  tick() {
    if (!this.ws || this.ws.readyState !== 1) return;
    const out = this.session.tick(myName());
    if (out.length) this.ws.send(out);
  }
  close() {
    this.closed = true;
    try { this.ws?.close(); } catch {}
  }
}

/* ------------------------------------------------------------------ joining and hosting */

let S = null; // { session, link, code, st, version, nameSent }

function remember(entry) {
  localStorage.setItem("farwire-web-last", JSON.stringify(entry));
}

async function join(input) {
  const parsed = JSON.parse(fw.parseJoin(input));
  if (parsed.error) throw new Error(parsed.error);
  if (parsed.invite) {
    const { relay, room, secret } = parsed.invite;
    const session = fw.WebSession.join(identity(), relay, room, secret);
    remember({ relay, room, secret, name: "" });
    return enter(session, null);
  }
  let { relay, code } = parsed.code;
  if (relay === fw.publicRelay() && relayInput.value.trim()) relay = relayInput.value.trim();
  connectMsg(`Looking up ${code}…`);
  const r = await oneShot(relay, fw.lookupFrame(code));
  if (!r.resolved) throw new Error(`No session has the code ${code} on ${relay}. Check the code, or that the host's session is open to the internet.`);
  const session = fw.WebSession.join(identity(), relay, r.resolved, undefined);
  remember({ relay, room: r.resolved, secret: null, code });
  return enter(session, code);
}

async function host(name) {
  const relay = relayInput.value.trim() || RELAY;
  wsUrl(relay);
  const session = fw.WebSession.host(identity(), relay, name);
  const secret = session.link.split("#")[1];
  let code = null;
  connectMsg("Claiming a short code on the relay…");
  for (let i = 0; i < 5 && !code; i++) {
    const c = fw.newCode();
    const r = await oneShot(relay, fw.registerFrame(c, session.roomId));
    if (r.registered) code = c;
  }
  remember({ relay, room: session.roomId, secret, code, hosted: true });
  return enter(session, code);
}

function enter(session, code) {
  connectMsg("");
  ensureAudio();
  S = { session, code, st: null, version: "", nameSent: null, status: "connecting", listed: null, listedAt: 0 };
  // Every session starts private.
  document.querySelector('input[name="vis"][value="private"]').checked = true;
  $("pubTitle").value = "";
  $("visFields").hidden = true;
  S.link = new Link(session, (state, detail) => {
    S.status = state;
    // A public listing lasts as long as the connection it was sent on: send it again.
    if (state === "connected" && S.listed) S.listed = null;
    renderConn(detail);
    refresh(true);
  });
  location.hash = "";
  $("connect").hidden = true;
  $("session").hidden = false;
  prefs = JSON.parse(localStorage.getItem(`farwire-web-mix-${session.roomId}`) || "{}");
  refresh(true);
}

function leave() {
  stop();
  S?.link.close();
  S = null;
  for (const st of strips.values()) st.dispose();
  strips.clear();
  buffers.clear();
  live.clear();
  $("mixer").innerHTML = "";
  $("lanes").innerHTML = "";
  $("session").hidden = true;
  $("connect").hidden = false;
  showRejoin();
}

const busy = (btn, f) => async (ev) => {
  ev.preventDefault();
  btn.disabled = true;
  try {
    await f();
  } catch (e) {
    connectMsg(e.message, "bad");
  } finally {
    btn.disabled = false;
  }
};
$("joinForm").onsubmit = busy($("joinBtn"), () => join($("joinInput").value));
$("hostForm").onsubmit = busy($("hostBtn"), () => host($("roomName").value));
$("leaveBtn").onclick = leave;

function showRejoin() {
  const last = JSON.parse(localStorage.getItem("farwire-web-last") || "null");
  document.querySelector(".rejoin")?.remove();
  if (!last?.room) return;
  const b = document.createElement("button");
  b.className = "btn small ghost rejoin";
  b.type = "button";
  b.textContent = last.hosted ? `Reopen the session you started (${last.code || last.room.slice(0, 8)})` : `Rejoin your last session (${last.code || last.room.slice(0, 8)})`;
  b.onclick = busy(b, async () => enter(fw.WebSession.join(identity(), last.relay, last.room, last.secret || undefined), last.code || null));
  $("joinForm").append(b);
}
showRejoin();

// /mixer/#join=<code or link> (from the dashboard): the secret stays in the fragment, never sent to a server.
const fromHash = new URLSearchParams(location.hash.slice(1)).get("join");
if (fromHash) {
  $("joinInput").value = fromHash;
  $("joinBtn").focus();
}

/* ------------------------------------------------------------------ audio */

let ctx = null;
let master = null;
let masterAn = null;
let masterDb = 0;
let prefs = {}; // channel id -> { db, pan, mute, solo }
const strips = new Map(); // channel id -> Strip
const buffers = new Map(); // take id -> { key, buf, peaks }
const live = new Map(); // take id -> { from, next }
let playing = false;
let startCtx = 0;
let startPos = 0;
let posStill = 0;
let sources = [];

function ensureAudio() {
  if (!ctx) {
    ctx = new AudioContext({ latencyHint: "interactive" });
    master = ctx.createGain();
    masterAn = ctx.createAnalyser();
    masterAn.fftSize = 1024;
    master.connect(masterAn);
    masterAn.connect(ctx.destination);
  }
  if (ctx.state === "suspended") ctx.resume();
}
document.addEventListener("pointerdown", () => ctx?.state === "suspended" && ctx.resume());

const savePrefs = () => S && localStorage.setItem(`farwire-web-mix-${S.session.roomId}`, JSON.stringify(prefs));
const pref = (id) => (prefs[id] ||= { db: 0, pan: 0, mute: false, solo: false });
function applyGains() {
  const anySolo = [...strips.keys()].some((id) => pref(id).solo);
  for (const [id, st] of strips) {
    const p = pref(id);
    const g = p.mute || (anySolo && !p.solo) ? 0 : dbToLin(p.db);
    st.fader.gain.setTargetAtTime(g, ctx.currentTime, 0.01);
    st.pan.pan.setTargetAtTime(p.pan, ctx.currentTime, 0.01);
  }
  master.gain.setTargetAtTime(dbToLin(masterDb), ctx.currentTime, 0.01);
}

const position = () => (playing ? startPos + Math.max(0, ctx.currentTime - startCtx) : posStill);

function stopSources() {
  for (const s of sources) {
    try { s.stop(); } catch {}
    s.disconnect();
  }
  sources = [];
}

function schedule() {
  stopSources();
  const st = S?.st;
  if (!st || !playing) return;
  for (const ch of st.channels) {
    const strip = strips.get(ch.id);
    if (!strip || ch.midi) continue;
    for (const t of ch.takes) {
      const b = buffers.get(t.id);
      if (!b || t.recording) continue;
      const t0 = t.start / t.rate;
      if (t0 + b.buf.duration <= startPos) continue;
      const src = ctx.createBufferSource();
      src.buffer = b.buf;
      src.connect(strip.input);
      src.start(startCtx + Math.max(0, t0 - startPos), Math.max(0, startPos - t0));
      sources.push(src);
    }
  }
}

function play() {
  ensureAudio();
  if (playing) return;
  startPos = posStill;
  startCtx = ctx.currentTime + 0.05;
  playing = true;
  schedule();
  $("play").textContent = "■ Stop";
}
function stop() {
  if (!playing) return;
  posStill = position();
  playing = false;
  stopSources();
  $("play").textContent = "▶ Play";
}
function seek(t) {
  const was = playing;
  stop();
  posStill = Math.max(0, t);
  if (was) play();
}
$("play").onclick = () => (playing ? stop() : play());
$("rew").onclick = () => seek(0);
document.addEventListener("keydown", (e) => {
  if (!S || e.target.closest("input, textarea, select")) return;
  if (e.code === "Space") {
    e.preventDefault();
    playing ? stop() : play();
  } else if (e.code === "Home") seek(0);
});

/** Renders each finished take through its channel's shared effects, when they change. */
function updateBuffers() {
  let changed = false;
  for (const ch of S.st.channels) {
    if (ch.midi) continue;
    const sig = JSON.stringify([ch.fx, ch.printGainDb]);
    for (const t of ch.takes) {
      if (t.recording || !t.have) continue;
      const key = `${sig}|${t.have}|${t.lossless}`;
      if (buffers.get(t.id)?.key === key) continue;
      const pcm = S.session.renderTake(t.id);
      if (!pcm?.length) continue;
      const buf = new AudioBuffer({ length: pcm.length, sampleRate: t.rate, numberOfChannels: 1 });
      buf.copyToChannel(pcm, 0);
      buffers.set(t.id, { key, buf, peaks: peaksOf(pcm) });
      changed = true;
    }
  }
  if (changed && playing) {
    // Pick up the new render where we are.
    posStill = position();
    startPos = posStill;
    startCtx = ctx.currentTime + 0.03;
    schedule();
  }
  return changed;
}

function peaksOf(pcm) {
  const n = Math.min(4000, pcm.length);
  const step = pcm.length / n;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let m = 0;
    const end = Math.floor((i + 1) * step);
    for (let j = Math.floor(i * step); j < end; j++) m = Math.max(m, Math.abs(pcm[j]));
    out[i] = m;
  }
  return out;
}

/** Plays takes that are still being recorded, as their audio arrives. */
function pumpLive() {
  const want = $("live").checked && ctx;
  const recording = new Set();
  for (const ch of S.st.channels) {
    if (ch.midi) continue;
    const strip = strips.get(ch.id);
    for (const t of ch.takes) {
      if (!t.recording) continue;
      recording.add(t.id);
      let l = live.get(t.id);
      if (!l) {
        // Start close to "now" in the take, not from its beginning.
        l = { from: Math.max(0, t.have - Math.floor(t.rate * 0.1)), next: 0 };
        live.set(t.id, l);
      }
      const pcm = S.session.takeSamples(t.id, l.from);
      if (!pcm.length) continue;
      l.from += pcm.length;
      if (!want || !strip) continue;
      const now = ctx.currentTime;
      if (l.next < now + 0.05 || l.next > now + 1.5) l.next = now + 0.25; // (re)start the jitter buffer
      const buf = new AudioBuffer({ length: pcm.length, sampleRate: t.rate, numberOfChannels: 1 });
      buf.copyToChannel(pcm, 0);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(strip.input);
      src.start(l.next);
      l.next += buf.duration;
    }
  }
  for (const id of live.keys()) if (!recording.has(id)) live.delete(id);
}

/* ------------------------------------------------------------------ export */

function wav24(channels, rate) {
  const n = channels[0].length;
  const ch = channels.length;
  const bytes = n * ch * 3;
  const out = new DataView(new ArrayBuffer(44 + bytes));
  const str = (o, s) => [...s].forEach((c, i) => out.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF");
  out.setUint32(4, 36 + bytes, true);
  str(8, "WAVE");
  str(12, "fmt ");
  out.setUint32(16, 16, true);
  out.setUint16(20, 1, true);
  out.setUint16(22, ch, true);
  out.setUint32(24, rate, true);
  out.setUint32(28, rate * ch * 3, true);
  out.setUint16(32, ch * 3, true);
  out.setUint16(34, 24, true);
  str(36, "data");
  out.setUint32(40, bytes, true);
  let o = 44;
  for (let i = 0; i < n; i++)
    for (let c = 0; c < ch; c++) {
      const v = Math.max(-1, Math.min(1, channels[c][i]));
      const x = Math.round(v < 0 ? v * 0x800000 : v * 0x7fffff);
      out.setUint8(o, x & 0xff);
      out.setUint8(o + 1, (x >> 8) & 0xff);
      out.setUint8(o + 2, (x >> 16) & 0xff);
      o += 3;
    }
  return new Blob([out], { type: "audio/wav" });
}

/** The session from 0 to its last finished take: all channels through your mix, or one channel dry of your mix. */
async function renderOffline(only) {
  const rate = 48000;
  const chans = S.st.channels.filter((c) => !c.midi && (!only || c.id === only));
  let end = 0;
  for (const c of chans) for (const t of c.takes) if (buffers.has(t.id) && !t.recording) end = Math.max(end, t.start / t.rate + buffers.get(t.id).buf.duration);
  if (!end) throw new Error("There are no finished takes to export yet.");
  const octx = new OfflineAudioContext(2, Math.ceil((end + 0.5) * rate), rate);
  const out = octx.createGain();
  out.gain.value = only ? 1 : dbToLin(masterDb);
  out.connect(octx.destination);
  const anySolo = chans.some((c) => pref(c.id).solo);
  for (const c of chans) {
    const p = pref(c.id);
    const g = octx.createGain();
    const pan = octx.createStereoPanner();
    g.gain.value = only ? 1 : p.mute || (anySolo && !p.solo) ? 0 : dbToLin(p.db);
    pan.pan.value = only ? 0 : p.pan;
    g.connect(pan).connect(out);
    for (const t of c.takes) {
      const b = buffers.get(t.id);
      if (!b || t.recording) continue;
      const src = octx.createBufferSource();
      src.buffer = b.buf;
      src.connect(g);
      src.start(t.start / t.rate);
    }
  }
  const r = await octx.startRendering();
  return wav24([r.getChannelData(0), r.getChannelData(1)], rate);
}

function download(blob, name) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name.replace(/[^\w .()-]+/g, "_");
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
$("exportMix").onclick = async () => {
  try {
    download(await renderOffline(null), `${S.st.room?.name || "mix"} - mix.wav`);
  } catch (e) {
    toast(e.message);
  }
};

/* ------------------------------------------------------------------ the mixer's strips */

const FX_PARAMS = {
  gain: [["db", "Gain", -24, 24, 0.5, (v) => `${v.toFixed(1)} dB`]],
  lowpass: [["cutoff_hz", "Cutoff", 200, 20000, 1, (v) => `${Math.round(v)} Hz`]],
  highpass: [["cutoff_hz", "Cutoff", 20, 2000, 1, (v) => `${Math.round(v)} Hz`]],
};
const FX_NAMES = { gain: "Gain", lowpass: "Low-pass", highpass: "High-pass" };

const tryOp = (f) => {
  try {
    f();
  } catch (e) {
    toast(e.message);
  }
};

class Strip {
  constructor(ch) {
    this.id = ch.id;
    this.input = ctx.createGain();
    this.fader = ctx.createGain();
    this.pan = ctx.createStereoPanner();
    this.an = ctx.createAnalyser();
    this.an.fftSize = 512;
    this.input.connect(this.fader).connect(this.pan).connect(this.an).connect(master);
    this.fxSig = null;
    this.el = document.createElement("div");
    this.el.className = "strip";
    const p = pref(ch.id);
    this.el.innerHTML = `
      <div><h3 class="nm"></h3><div class="owner"></div></div>
      <div class="rec" hidden>Recording</div>
      <div class="midi-note" hidden>MIDI channel: shown on the timeline, not played in the browser yet.</div>
      <div class="fader-row">
        <input type="range" min="-60" max="12" step="0.5" value="${p.db}" class="fd" aria-label="Fader" />
        <div class="meter"><i></i></div>
        <div class="fader-info"><span class="dbv"></span><span>local mix</span></div>
      </div>
      <label class="small">Pan <input type="range" class="h pn" min="-1" max="1" step="0.01" value="${p.pan}" /></label>
      <div class="toggles"><button class="m" title="Mute">M</button><button class="s" title="Solo">S</button></div>
      <div class="shared">
        <div class="shared-title" title="Signed by you and applied in every DAW in the session">Shared with the session</div>
        <label class="small">Print level <span class="pgv"></span><input type="range" class="h pg" min="-24" max="12" step="0.5" /></label>
        <div class="fxs"></div>
        <div class="row"><select class="addkind" aria-label="Effect"><option value="gain">Gain</option><option value="lowpass">Low-pass</option><option value="highpass">High-pass</option></select>
          <button class="btn small ghost small-btn add">Add effect</button></div>
      </div>
      <button class="btn small ghost small-btn stem">Download stem</button>`;
    const q = (s) => this.el.querySelector(s);
    this.meter = q(".meter i");
    const fd = q(".fd");
    const showDb = () => (q(".dbv").textContent = `${(+fd.value).toFixed(1)} dB`);
    showDb();
    fd.oninput = () => {
      pref(this.id).db = +fd.value;
      showDb();
      applyGains();
      savePrefs();
    };
    fd.ondblclick = () => ((fd.value = 0), fd.oninput());
    const pn = q(".pn");
    pn.oninput = () => ((pref(this.id).pan = +pn.value), applyGains(), savePrefs());
    pn.ondblclick = () => ((pn.value = 0), pn.oninput());
    const toggle = (cls, key) => {
      const b = q(`.toggles .${cls}`);
      b.classList.toggle("on", pref(this.id)[key]);
      b.onclick = () => {
        pref(this.id)[key] = !pref(this.id)[key];
        b.classList.toggle("on", pref(this.id)[key]);
        applyGains();
        savePrefs();
      };
    };
    toggle("m", "mute");
    toggle("s", "solo");
    const pg = q(".pg");
    pg.oninput = () => (q(".pgv").textContent = `${(+pg.value).toFixed(1)} dB`);
    pg.onchange = () => tryOp(() => S.session.setPrintGain(this.id, +pg.value));
    q(".add").onclick = () => tryOp(() => S.session.addFx(this.id, q(".addkind").value));
    q(".stem").onclick = async () => {
      try {
        const ch = S.st.channels.find((c) => c.id === this.id);
        download(await renderOffline(this.id), `${ch.ownerName} - ${ch.name}.wav`);
      } catch (e) {
        toast(e.message);
      }
    };
    applyGains();
  }

  update(ch) {
    const q = (s) => this.el.querySelector(s);
    q(".nm").textContent = ch.name || "Untitled";
    q(".owner").textContent = `${ch.ownerName}${ch.mine ? " (you)" : ""}`;
    q(".rec").hidden = !ch.takes.some((t) => t.recording);
    q(".midi-note").hidden = !ch.midi;
    for (const s of [".fader-row", ".toggles", ".shared", ".stem"]) q(s).hidden = ch.midi;
    q(".pn").closest("label").hidden = ch.midi;
    const pg = q(".pg");
    if (document.activeElement !== pg) {
      pg.value = ch.printGainDb;
      pg.oninput();
    }
    // Rebuild the effect list only when it changed and nobody is dragging in it.
    const sig = JSON.stringify(ch.fx);
    if (sig === this.fxSig || q(".fxs").contains(document.activeElement)) return;
    this.fxSig = sig;
    q(".fxs").replaceChildren(
      ...ch.fx.map((f) => {
        const d = document.createElement("div");
        d.className = "fx";
        d.innerHTML = `<div class="row"><b>${esc(FX_NAMES[f.kind] || f.kind)}</b><span class="muted">by ${esc(f.mine ? "you" : f.author)}</span><span class="spacer"></span><button class="x" title="Remove">×</button></div>`;
        d.querySelector(".x").onclick = () => tryOp(() => S.session.removeFx(this.id, f.id));
        for (const [param, label, min, max, step, show] of FX_PARAMS[f.kind] || []) {
          const v = f.params[param] ?? min;
          const l = document.createElement("label");
          l.className = "small";
          l.innerHTML = `${label} <span class="v">${show(v)}</span><input type="range" class="h" min="${min}" max="${max}" step="${step}" value="${v}" />`;
          const r = l.querySelector("input");
          r.oninput = () => (l.querySelector(".v").textContent = show(+r.value));
          r.onchange = () => tryOp(() => S.session.setFxParam(this.id, f.id, param, +r.value));
          d.append(l);
        }
        return d;
      })
    );
  }

  dispose() {
    this.an.disconnect();
    this.el.remove();
  }
}

function masterStrip() {
  const el = document.createElement("div");
  el.className = "strip master";
  el.innerHTML = `<div><h3>Master</h3><div class="owner">your mix</div></div>
    <div class="fader-row"><input type="range" min="-60" max="12" step="0.5" value="${masterDb}" class="fd" aria-label="Master fader" />
    <div class="meter"><i></i></div><div class="fader-info"><span class="dbv">${masterDb.toFixed(1)} dB</span><span>local mix</span></div></div>`;
  const fd = el.querySelector(".fd");
  fd.oninput = () => {
    masterDb = +fd.value;
    el.querySelector(".dbv").textContent = `${masterDb.toFixed(1)} dB`;
    applyGains();
  };
  fd.ondblclick = () => ((fd.value = 0), fd.oninput());
  el.meter = el.querySelector(".meter i");
  return el;
}
let masterEl = null;

/* ------------------------------------------------------------------ session view */

function renderConn(detail) {
  const el = $("conn");
  const map = {
    connecting: ["connecting", "warn"],
    waking: ["waking the relay…", "warn"],
    connected: ["connected", "ok"],
    offline: ["reconnecting…", "warn"],
    error: ["can't connect", "bad"],
  };
  const [text, cls] = map[S.status] || [S.status, ""];
  el.textContent = text;
  el.className = `status ${cls}`;
  if (detail) sessionMsg(detail, "bad");
}

function sessionMsg(text, kind = "") {
  const el = $("sessionMsg");
  el.hidden = !text;
  el.className = `banner ${kind}`;
  el.textContent = text || "";
}

function shareChip(label, value) {
  return `<span class="share"><span>${label}</span><code title="${esc(value)}">${esc(value)}</code><button class="btn small ghost" data-copy="${esc(value)}">Copy</button></span>`;
}

function renderSessionBar(st) {
  $("roomTitle").textContent = st.room?.name || "Session";
  $("roomId").textContent = `#${S.session.roomId.slice(0, 8)}`;
  const share = [];
  if (S.code) share.push(shareChip("Code", S.code));
  if (st.link) share.push(shareChip("Invite link", st.link));
  share.push(`<span>Relay <span class="mono">${esc(st.relay)}</span></span>`);
  $("shareRow").innerHTML = share.join("");
  $("shareRow").querySelectorAll("[data-copy]").forEach(
    (b) => (b.onclick = () => navigator.clipboard.writeText(b.dataset.copy).then(() => toast("Copied")))
  );
  $("people").innerHTML = st.members
    .filter((m) => !m.removed)
    .map((m) => `<span class="person${m.me ? " me" : ""}" title="${esc(m.short)} · ${esc(m.via)}">${esc(m.name)}${m.me ? " (you)" : ""}${st.room && m.actor === st.room.host ? " · host" : ""}</span>`)
    .join("");

  const msgs = {
    loading: "Loading the session's history…",
    waiting: "Waiting for the host to let you in. They'll see your name in their farwire window.",
    joining: "Joining…",
    removed: "The host removed you from this session.",
  };
  const kind = st.status === "removed" ? "bad" : "info";
  if (S.status === "connected" || st.status === "removed") sessionMsg(msgs[st.status] || "", kind);
  if (S.status === "waking") sessionMsg("Waking up the relay. On the free plan this can take up to a minute…", "info");

  $("knocks").innerHTML = st.knocks
    .map(
      (k) => `<div class="banner info knock"><span><b>${esc(k.name)}</b> <span class="mono">${esc(k.short)}</span> wants to join.</span><span class="spacer"></span>
        <button class="btn small" data-admit="${k.actor}">Let in</button><button class="btn small ghost" data-deny="${k.actor}">Ignore</button></div>`
    )
    .join("");
  $("knocks").querySelectorAll("[data-admit]").forEach((b) => (b.onclick = () => tryOp(() => S.session.admit(b.dataset.admit))));
  $("knocks").querySelectorAll("[data-deny]").forEach((b) => (b.onclick = () => tryOp(() => S.session.deny(b.dataset.deny))));
}

function renderMixer(st) {
  ensureAudio();
  const mixer = $("mixer");
  const ids = new Set(st.channels.map((c) => c.id));
  for (const [id, s] of strips) if (!ids.has(id)) (s.dispose(), strips.delete(id));
  for (const ch of st.channels) {
    if (!strips.has(ch.id)) strips.set(ch.id, new Strip(ch));
    strips.get(ch.id).update(ch);
  }
  if (!masterEl) masterEl = masterStrip();
  const order = [...st.channels.map((c) => strips.get(c.id).el), masterEl];
  if (!st.channels.length) {
    const e = (renderMixer.empty ||= document.createElement("div"));
    e.className = "empty empty-mixer";
    e.textContent = st.status === "member" ? "No channels yet. When someone puts farwire on a track in Send mode, it shows up here." : "Channels show up here once you're in.";
    order.unshift(e);
  }
  // Only touch the DOM when the order changed: moving a strip would end a fader drag.
  if (order.length !== mixer.children.length || order.some((el, i) => mixer.children[i] !== el)) mixer.replaceChildren(...order);
  applyGains();
}

/* ---- timeline ---- */
let timelineLen = 30;

function renderTimeline(st) {
  let end = 0;
  for (const c of st.channels) for (const t of c.takes) end = Math.max(end, (t.start + (t.len ?? t.have)) / t.rate);
  timelineLen = Math.max(30, Math.ceil((Math.max(end, position()) + 5) / 10) * 10);
  const step = [5, 10, 15, 30, 60, 120, 300].find((s) => timelineLen / s <= 12) || 600;
  $("ruler").innerHTML = Array.from({ length: Math.floor(timelineLen / step) + 1 }, (_, i) => `<span style="left:${((i * step) / timelineLen) * 100}%">${fmtTime(i * step).replace(/\.\d+$/, "")}</span>`).join("");
  const lanes = $("lanes");
  lanes.replaceChildren(
    ...st.channels.map((c) => {
      const lane = document.createElement("div");
      lane.className = "lane";
      lane.innerHTML = `<span class="lane-name">${esc(c.ownerName)} · ${esc(c.name)}${c.midi ? " (MIDI)" : ""}</span><canvas></canvas>`;
      requestAnimationFrame(() => drawLane(lane.querySelector("canvas"), c));
      return lane;
    })
  );
}

function drawLane(cv, ch) {
  const w = (cv.width = cv.clientWidth * devicePixelRatio);
  const h = (cv.height = cv.clientHeight * devicePixelRatio);
  const g = cv.getContext("2d");
  for (const t of ch.takes) {
    const x0 = ((t.start / t.rate) / timelineLen) * w;
    const len = (t.len ?? t.have) / t.rate;
    const x1 = Math.max(x0 + 2, ((t.start / t.rate + len) / timelineLen) * w);
    g.fillStyle = t.recording ? "rgba(255,107,129,0.18)" : ch.midi ? "rgba(124,242,255,0.12)" : "rgba(139,123,255,0.16)";
    g.fillRect(x0, 2, x1 - x0, h - 4);
    const b = buffers.get(t.id);
    if (b) {
      g.fillStyle = "rgba(200,190,255,0.85)";
      const n = b.peaks.length;
      for (let x = Math.floor(x0); x < x1; x++) {
        const p = b.peaks[Math.min(n - 1, Math.floor(((x - x0) / (x1 - x0)) * n))];
        const ph = Math.max(1, p * (h - 8));
        g.fillRect(x, h / 2 - ph / 2, 1, ph);
      }
    }
  }
}

$("timeline").onclick = (e) => {
  const r = $("timeline").getBoundingClientRect();
  seek(((e.clientX - r.left) / r.width) * timelineLen);
};

/* ------------------------------------------------------------------ public or private */

const isPublic = () => document.querySelector('input[name="vis"]:checked').value === "public";
document.querySelectorAll('input[name="vis"]').forEach((r) => (r.onchange = () => ($("visFields").hidden = !isPublic())));
$("pubTags").value = localStorage.getItem("farwire-web-tags") || "";
$("pubTags").oninput = () => localStorage.setItem("farwire-web-tags", $("pubTags").value);

/** Host: keeps the relay's public listing in step with the switch, title, tags and head count. */
function keepListing() {
  const st = S.st;
  if (!st) return;
  $("visibility").hidden = !st.isHost;
  if (!st.isHost) return;
  const people = st.members.filter((m) => !m.removed).length;
  const want = isPublic() && S.code ? JSON.stringify([$("pubTitle").value.trim(), $("pubTags").value, myName(), people]) : null;
  const note = $("visNote");
  if (!isPublic()) note.textContent = "Only people you give the link or code to can join.";
  else if (!S.code) note.textContent = "This session has no code on the relay, so it can't be listed.";
  else if (S.listed) note.textContent = "Listed: anyone can find it on Public sessions and ask to join. You still let each person in.";
  else note.textContent = "Listing…";
  if (want === S.listed) return;
  if (want && performance.now() - S.listedAt < 1000) return; // not on every keystroke
  if (want) {
    const frame = S.session.listingFrame(S.code, $("pubTitle").value, $("pubTags").value, myName());
    if (frame && S.link.send(frame)) {
      S.listed = want;
      S.listedAt = performance.now();
    }
  } else if (S.link.send(S.session.unlistFrame())) {
    S.listed = null;
  }
}

/* ------------------------------------------------------------------ main loop */

function refresh(force = false) {
  if (!S) return;
  const v = S.session.version;
  if (!force && v === S.version) return;
  S.version = v;
  S.st = JSON.parse(S.session.state());
  const st = S.st;
  // Tell the session our name once we're in (and whenever it changes).
  const me = st.members.find((m) => m.me);
  if (st.status === "member" && me && S.nameSent !== myName() && me.name !== myName()) {
    tryOp(() => S.session.setName(myName()));
    S.nameSent = myName();
  }
  const newAudio = updateBuffers();
  renderSessionBar(st);
  renderMixer(st);
  renderTimeline(st);
  if (newAudio) renderTimeline(st);
}

setInterval(() => {
  if (!S) return;
  S.link.tick();
  refresh();
  if (S.st) {
    pumpLive();
    keepListing();
  }
}, 40);

function frame() {
  if (S && ctx) {
    const t = position();
    $("pos").textContent = fmtTime(t);
    $("playhead").style.left = `${Math.min(100, (t / timelineLen) * 100)}%`;
    const buf = new Float32Array(512);
    const level = (an, el) => {
      an.getFloatTimeDomainData(buf.subarray(0, an.fftSize));
      let m = 0;
      for (let i = 0; i < an.fftSize; i++) m = Math.max(m, Math.abs(buf[i]));
      const db = 20 * Math.log10(m || 1e-6);
      el.style.height = `${Math.max(0, Math.min(100, ((db + 60) / 66) * 100))}%`;
    };
    for (const s of strips.values()) level(s.an, s.meter);
    if (masterEl) {
      masterAn.fftSize = 512;
      level(masterAn, masterEl.meter);
    }
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
nameInput.addEventListener("change", () => S && refresh(true));
window.addEventListener("resize", () => S?.st && renderTimeline(S.st));
