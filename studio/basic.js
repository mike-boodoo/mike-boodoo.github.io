/*
 * Plain-English commands without a language model, for demo mode: "add reverb to the
 * vocals", "turn the bass down 3 dB". Returns the DAW function to call, or throws with
 * what it does understand. The real agent (supabase/functions/daw/core/agent.js) replaces it
 * once a backend is connected.
 */
import { DawError } from "../supabase/functions/daw/core/daw.js";

const EFFECTS = { reverb: "reverb", verb: "reverb", delay: "delay", echo: "delay", eq: "eq", equalizer: "eq", compressor: "compressor", compression: "compressor", saturator: "saturator", saturation: "saturator", chorus: "chorus", limiter: "limiter" };
const HELP = 'Demo mode only knows simple commands, like "add reverb to vocals", "turn the bass down 3 dB", "pan guitar 30 left", "mute drums", "rename Audio 3 to Vocals" or "set the tempo to 124".';

const plain = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

function findTrack(said, tracks) {
  const want = plain(said).replace(/^(the|my) /, "").replace(/ (track|channel)$/, "");
  const names = tracks.map((t) => ({ t, n: plain(t.name) }));
  const stem = (s) => s.replace(/s$/, "");
  for (const match of [(n) => n === want, (n) => stem(n) === stem(want), (n) => want && ` ${n} `.includes(` ${stem(want)}`)]) {
    const hits = names.filter(({ n }) => match(n));
    if (hits.length === 1) return hits[0].t;
    if (hits.length > 1) throw new DawError(`More than one track fits "${said.trim()}": ${hits.map((h) => h.t.name).join(", ")}. Which one?`);
  }
  throw new DawError(`There's no track called "${said.trim()}". The tracks are: ${tracks.map((t) => t.name).join(", ")}.`);
}

export function parseCommand(text, summary) {
  const s = text.trim().replace(/[.!?]+$/, "").replace(/^(please|can you|could you)\s+/i, "");
  const track = (said) => findTrack(said, summary.tracks);
  let m;
  if ((m = /^(?:set |change )?(?:the )?tempo (?:to )?(\d+(?:\.\d+)?)(?: ?bpm)?$/i.exec(s))) return ["set_tempo", { bpm: +m[1] }];
  if ((m = /^(?:add|put) (?:an? |some |more )?(?:(\d+)% )?(\w+) (?:to|on) (.+?)(?: at (\d+)%)?$/i.exec(s)) && Object.hasOwn(EFFECTS, m[2].toLowerCase())) {
    const mix = m[1] ?? m[4];
    return ["add_effect", { track: track(m[3]).id, effect: EFFECTS[m[2].toLowerCase()], ...(mix ? { mix: +mix } : {}) }];
  }
  if ((m = /^(un)?mute (.+)$/i.exec(s))) return ["set_mute", { track: track(m[2]).id, muted: !m[1] }];
  if ((m = /^rename (.+?) (?:to|as) (.+)$/i.exec(s))) return ["rename_track", { track: track(m[1]).id, name: m[2] }];
  if ((m = /^pan (.+?) (?:to (?:the )?)?(?:(hard )?(left|right)|(\d+)%? (left|right)|(centre|center))$/i.exec(s))) {
    const amount = m[6] ? 0 : m[4] ? +m[4] : m[2] ? 100 : 30;
    return ["set_pan", { track: track(m[1]).id, pan: /left/i.test(m[3] || m[5] || "") ? -amount : amount }];
  }
  if ((m = /^set (.+?)(?: volume| level)? to (-?\d+(?:\.\d+)?) ?db$/i.exec(s))) return ["set_volume", { track: track(m[1]).id, db: +m[2] }];
  if ((m = /^turn (?:(up|down) (.+?)|(.+?) (up|down))(?: by)?(?: (\d+(?:\.\d+)?) ?db)?$/i.exec(s))) {
    const t = track(m[2] || m[3]);
    const step = (m[5] ? +m[5] : 2) * (/up/i.test(m[1] || m[4]) ? 1 : -1);
    return ["set_volume", { track: t.id, db: Math.round(Math.max(-70, (t.volume_db ?? -70) + step) * 10) / 10 }];
  }
  throw new DawError(HELP);
}
