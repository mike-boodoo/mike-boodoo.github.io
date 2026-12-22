/* node --test "tests/*.test.js" */
import { test } from "node:test";
import assert from "node:assert/strict";
import { gunzipSync } from "node:zlib";
import { DawError, TOOLS, openProject, run } from "../supabase/functions/daw/core/daw.js";
import { runAgent } from "../supabase/functions/daw/core/agent.js";
import { makeHandler } from "../supabase/functions/daw/core/handler.js";
import { createCloudStudio } from "../studio/api.js";
import { RPP, liveSet } from "./fixtures.js";

const enc = (s) => new TextEncoder().encode(s);
const als = (o) => openProject(liveSet(o).bytes);
const rpp = () => openProject(enc(RPP));
const track = (doc, id) => doc.summary().tracks.find((t) => t.id === id);
const throws = (f, re) => assert.throws(f, (e) => e instanceof DawError && re.test(e.message));

test("a project that isn't changed comes back byte for byte", async () => {
  assert.equal(gunzipSync(await (await als()).bytes()).toString(), liveSet().xml);
  assert.equal(new TextDecoder().decode(await (await rpp()).bytes()), RPP);
});

test("files that aren't projects are refused", async () => {
  await assert.rejects(openProject(enc("hello")), DawError);
  await assert.rejects(openProject(new Uint8Array([0x1f, 0x8b, 1, 2])), DawError);
  await assert.rejects(openProject(enc(RPP.slice(0, 600))), DawError);
});

test("Live: summary", async () => {
  const s = (await als()).summary();
  assert.equal(s.tempo, 120);
  assert.deepEqual(s.tracks.map((t) => [t.id, t.name, t.type]), [["8", "Lead Vocals", "audio"], ["9", "Keys & Pad", "midi"], ["10", "Empty MIDI", "midi"], ["2", "A-Reverb", "return"], ["master", "Master", "master"]]);
  assert.deepEqual(s.tracks[1].sends, [{ to: "2", name: "A-Reverb", db: -6 }]);
  assert.deepEqual(s.can_add, ["reverb"]);
});

test("Live: reverb is copied with its own ids, at an insert's mix", async () => {
  const doc = await als();
  for (const t of ["8", "9", "8"]) run(doc, "add_effect", { track: t, effect: "reverb", mix: 30 });
  const xml = gunzipSync(await doc.bytes()).toString();
  assert.deepEqual(track(doc, "8").effects, [{ number: 1, name: "Reverb", on: true }, { number: 2, name: "Reverb", on: true }]);
  assert.equal(track(doc, "9").effects[1].name, "Reverb");
  assert.equal(run(doc, "get_effect", { track: "8", effect_number: 1 }).result.settings[0].value, 30);
  assert.equal(run(doc, "get_effect", { track: "2", effect_number: 1 }).result.settings[0].value, 100);
  const ids = [...xml.matchAll(/<[\w.]*(?:Target|Pointee)[\w.]* Id="(\d+)"/g)].map((m) => +m[1]);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(Math.max(...ids) < +/<NextPointeeId Value="(\d+)"/.exec(xml)[1]);
  assert.match(xml, /<Devices><Reverb Id="0">[\s\S]*?<Reverb Id="1">/);
  assert.equal(xml.match(/<KeyMidi>/g).length, 1);
  await openProject(await doc.bytes());
  for (const t of ["8", "8"]) run(doc, "remove_effect", { track: t, effect_number: 1 });
  assert.deepEqual(track(doc, "8").effects, []);
});

test("Live: refusals leave the set alone", async () => {
  const doc = await als({ withReverb: false, tempoPoints: 2 });
  const before = doc.x;
  throws(() => run(doc, "add_effect", { track: "8", effect: "reverb" }), /no reverb anywhere/);
  throws(() => run(doc, "add_effect", { track: "10", effect: "reverb" }), /no instrument/);
  throws(() => run(doc, "set_tempo", { bpm: 90 }), /automated/);
  throws(() => run(doc, "set_volume", { track: "99", db: 0 }), /no track/);
  throws(() => run(doc, "set_volume", { track: "8" }), /missing/);
  throws(() => run(doc, "set_volume", { track: "8", db: "0" }), /number/);
  throws(() => run(doc, "constructor", {}), /no function/);
  assert.equal(doc.x, before);
});

test("Live: the other functions", async () => {
  const doc = await als();
  run(doc, "set_tempo", { bpm: 98.5 });
  assert.match(doc.x, /<FloatEvent Id="0" Time="-63072000" Value="98.5"/);
  assert.equal(doc.summary().tempo, 98.5);
  run(doc, "rename_track", { track: "8", name: `Vox "A" & <B> $&` });
  run(doc, "set_volume", { track: "8", db: -6 });
  run(doc, "set_pan", { track: "8", pan: -30 });
  run(doc, "set_mute", { track: "8", muted: true });
  run(doc, "set_send", { track: "8", to: "2", db: -12 });
  const t = track(doc, "8");
  assert.deepEqual([t.name, t.volume_db, t.pan, t.muted, t.sends[0].db], [`Vox "A" & <B> $&`, -6, -30, true, -12]);
  run(doc, "set_volume", { track: "master", db: -1 });
  assert.equal(track(doc, "master").volume_db, -1);
  run(doc, "set_effect_setting", { track: "2", effect_number: 1, setting: "DecayTime", value: 4000 });
  throws(() => run(doc, "set_effect_setting", { track: "2", effect_number: 1, setting: "DecayTime", value: 1 }), /200 to 60000/);
  throws(() => run(doc, "set_effect_setting", { track: "2", effect_number: 1, setting: "RoomType", value: 9 }), /no setting/);
});

test("Live: after edits, what's remembered matches the file read afresh", async () => {
  const doc = await als();
  const steps = [
    ["add_effect", { track: "8", effect: "reverb" }], ["add_effect", { track: "8", effect: "reverb", mix: 5 }], ["rename_track", { track: "8", name: "A much longer name than before" }],
    ["set_volume", { track: "9", db: -3.5 }], ["remove_effect", { track: "8", effect_number: 1 }], ["set_tempo", { bpm: 101.25 }], ["add_effect", { track: "master", effect: "reverb" }],
    ["rename_track", { track: "9", name: "K" }], ["remove_effect", { track: "8", effect_number: 1 }], ["add_effect", { track: "8", effect: "reverb" }], ["set_mute", { track: "8", muted: true }],
  ];
  for (const [name, input] of steps) {
    run(doc, name, input);
    const fresh = await openProject(await doc.bytes());
    assert.equal(fresh.x, doc.x);
    assert.deepEqual(doc.summary(), fresh.summary(), name);
  }
});

test("REAPER: summary", async () => {
  const s = (await rpp()).summary();
  assert.equal(s.daw, "REAPER 7.22");
  assert.deepEqual(s.tracks[0].sends, [{ to: "2", name: "Bass", db: -12 }]);
  assert.deepEqual(s.tracks[1], { id: "2", name: "Bass", type: "track", volume_db: -6, pan: -25, muted: true, effects: [{ number: 1, name: "guitar/distort", on: true }, { number: 2, name: "Low cut", on: true }], sends: [] });
});

test("REAPER: every added plugin names itself by its id", async () => {
  const doc = await rpp();
  for (const effect of ["reverb", "delay", "eq", "compressor"]) run(doc, "add_effect", { track: "1", effect });
  const ids = [...doc.lines.join("\n").matchAll(/\(Cockos\)" (\w+)\.dll 0 "" (\d+)<([0-9A-F]{32})>/g)];
  assert.equal(ids.length, 4);
  for (const [, dll, id, hex] of ids) {
    const text = Buffer.from(hex, "hex").toString("latin1");
    assert.equal(text.slice(0, 3), "VST");
    assert.equal(Buffer.from(hex, "hex").readUInt32BE(3), +id);
    assert.equal(text.slice(7).replace(/\0/g, ""), dll.slice(0, 9));
  }
});

test("REAPER: effects go in the right chain, and edits hold", async () => {
  const doc = await rpp();
  run(doc, "add_effect", { track: "1", effect: "reverb" });
  run(doc, "add_effect", { track: "2", effect: "reverb", mix: 40 });
  run(doc, "add_effect", { track: "master", effect: "compressor" });
  const again = await openProject(await doc.bytes());
  assert.deepEqual(track(again, "1").effects, [{ number: 1, name: "ReaVerbate", on: true }]);
  assert.equal(track(again, "2").effects.length, 3);
  assert.equal(track(again, "master").effects[0].name, "ReaComp");
  const mix = (t, n) => run(again, "get_effect", { track: t, effect_number: n }).result.settings[0].value;
  assert.deepEqual([mix("1", 1), mix("2", 2), mix("2", 3), mix("2", 1)], [25, 80, 40, 100]);
  run(again, "set_effect_setting", { track: "2", effect_number: 1, setting: "mix", value: 60 });
  run(again, "set_effect_on", { track: "2", effect_number: 1, on: false });
  run(again, "remove_effect", { track: "2", effect_number: 2 });
  assert.deepEqual(track(again, "2").effects.map((e) => [e.name, e.on]), [["guitar/distort", false], ["ReaVerbate", true]]);
  assert.equal(mix("2", 1), 60);
  run(again, "rename_track", { track: "2", name: `Sub "bass"` });
  run(again, "set_send", { track: "1", to: "2", db: -20 });
  run(again, "set_volume", { track: "2", db: -70 });
  assert.match(run(again, "set_tempo", { bpm: 90 }).result, /line up/);
  assert.equal(again.summary().tempo, 90);
  const t = track(again, "2");
  assert.deepEqual([t.name, t.volume_db, track(again, "1").sends[0].db], [`Sub "bass"`, null, -20]);
  assert.ok((again.lines.join("\r\n").match(/\n/g) || []).length === (new TextDecoder().decode(await again.bytes()).match(/\r\n/g) || []).length);
});

/* ---------------------------------------------------------------- The function */

const ID = "11111111-1111-4111-8111-111111111111";
function memoryStore() {
  const files = new Map([["orig", liveSet().bytes]]);
  let row = { id: ID, name: "Song", format: "ableton", rev: 0, versions: [{ path: "orig", note: "Uploaded", at: "" }], chat: [] };
  return {
    files,
    row: () => row,
    get: async () => structuredClone(row),
    read: async (p) => files.get(p),
    create: async (r) => structuredClone((row = { ...r, id: ID, rev: 0, chat: [] })),
    discard: async (p) => void files.delete(p),
    async save(old, { bytes, patch }) {
      if (old.rev !== row.rev) throw new DawError("changed somewhere else");
      if (bytes) files.set((patch.versions.at(-1).path = crypto.randomUUID()), bytes);
      return structuredClone((row = { ...row, ...patch, rev: row.rev + 1 }));
    },
  };
}
/* Stands in for the SDK's tool runner: plays a script of tool calls, then a last message. */
const fakeClaude = (script, stop = "end_turn") => {
  const seen = [];
  const client = { beta: { messages: { toolRunner(params) {
    seen.push(params);
    return (async function* () {
      for (const [name, input] of script) {
        yield { stop_reason: "tool_use", content: [{ type: "tool_use", name, input }] };
        try { seen.push(await params.tools.find((t) => t.name === name).run(input)); } catch (e) { seen.push(e.message); }
      }
      yield { stop_reason: stop, content: [{ type: "text", text: "Done." }] };
    })();
  } } } };
  return { seen, agent: (turn) => runAgent({ client, betaTool: (t) => t, ...turn }) };
};
const ask = async (handler, body) => {
  const res = await handler(new Request("http://x/daw", { method: "POST", body: JSON.stringify({ id: ID, ...body }) }));
  const text = await res.text();
  return { status: res.status, events: text.trim().split("\n").map((l) => JSON.parse(l)) };
};

test("the agent edits, the edit is saved as a version, and undo steps back", async () => {
  const store = memoryStore();
  const claude = fakeClaude([["set_volume", { track: "nope", db: 0 }], ["add_effect", { track: "8", effect: "reverb" }]]);
  const handler = makeHandler({ signIn: async () => ({ store, takeTurn: async () => {} }), agent: claude.agent });
  const { events } = await ask(handler, { action: "chat", message: "add reverb to the vocals" });
  assert.deepEqual(events.map((e) => e.type), ["edit", "done"]);
  assert.equal(events[1].summary.tracks[0].effects[0].name, "Reverb");
  assert.equal(claude.seen[0].tools.length, TOOLS.length);
  assert.match(claude.seen[1], /no track/);
  assert.equal(store.row().versions.length, 2);
  assert.deepEqual(store.row().chat.map((m) => m.role), ["user", "assistant"]);
  const undone = await ask(handler, { action: "undo" });
  assert.deepEqual(undone.events[0].summary.tracks[0].effects, []);
  const called = await ask(handler, { action: "call", tool: "set_mute", input: { track: "8", muted: true } });
  assert.equal(called.events[0].summary.tracks[0].muted, true);
});

test("a turn that doesn't finish saves nothing", async () => {
  for (const stop of ["refusal", "max_tokens", "tool_use"]) {
    const store = memoryStore();
    const { agent } = fakeClaude([["set_mute", { track: "8", muted: true }]], stop);
    const { events } = await ask(makeHandler({ signIn: async () => ({ store, takeTurn: async () => {} }), agent }), { action: "chat", message: "hi" });
    assert.equal(events.at(-1).type, "error");
    assert.equal(store.row().rev, 0);
  }
});

test("who may ask, and how often", async () => {
  const store = memoryStore();
  const { agent } = fakeClaude([]);
  assert.equal((await ask(makeHandler({ signIn: async () => null, agent }), { action: "open" })).status, 401);
  const spent = makeHandler({ signIn: async () => ({ store, takeTurn: async () => { throw new DawError("limit"); } }), agent });
  assert.equal((await ask(spent, { action: "chat", message: "hi" })).status, 400);
  const keyless = makeHandler({ signIn: async () => ({ store }), agent: null });
  assert.equal((await ask(keyless, { action: "chat", message: "hi" })).status, 503);
  assert.equal((await ask(keyless, { action: "open", id: "x" })).status, 400);
});

test("the client an app uses, against the function: upload, chat with and without streaming, download", async () => {
  const store = memoryStore();
  store.files.clear();
  const { agent } = fakeClaude([["set_mute", { track: "8", muted: true }]]);
  const handler = makeHandler({ signIn: async (req) => (req.headers.get("Authorization") === "Bearer T" ? { store, takeTurn: async () => {} } : null), agent });
  const supabase = {
    auth: { getSession: async () => ({ data: { session: { access_token: "T", user: { id: "me" } } } }) },
    storage: { from: () => ({ upload: async (p, b) => (store.files.set(p, b), { data: {} }), download: async (p) => ({ data: new Blob([store.files.get(p)]) }) }) },
  };
  for (const streaming of [true, false]) {
    const fetch = async (url, init) => {
      assert.equal(url, "https://x.test/functions/v1/daw");
      const res = await handler(new Request(url, init));
      return streaming ? res : { ok: res.ok, json: () => res.json(), text: () => res.text() };
    };
    const studio = createCloudStudio({ supabase, url: "https://x.test", anonKey: "k", fetch });
    const id = await studio.upload("Song", liveSet().bytes);
    const edits = [];
    const done = await studio.chat(id, "mute the vocals", (t) => edits.push(t));
    assert.deepEqual(edits, ["Track muted."]);
    assert.equal(done.reply, "Done.");
    const file = await openProject(new Uint8Array(await (await studio.download(done.project)).arrayBuffer()));
    assert.equal(track(file, "8").muted, true);
    const had = store.files.size;
    await assert.rejects(studio.upload("Junk", enc("not a project")), /isn't a project file/);
    assert.equal(store.files.size, had);
  }
});
