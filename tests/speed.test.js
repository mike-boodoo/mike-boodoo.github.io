import { test } from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { openProject, run } from "../supabase/functions/daw/core/daw.js";
import { liveSet } from "./fixtures.js";

test("a big set is opened and edited well inside the cloud's 2 s of CPU", async () => {
  const pad = `<MidiClip Id="0"><Notes>${`<MidiNoteEvent Time="1" Duration="0.25" Velocity="100" />`.repeat(500000)}</Notes></MidiClip>`;
  const xml = liveSet().xml.replace("<ClipSlotList />", `<ClipSlotList>${pad}</ClipSlotList>`);
  const bytes = new Uint8Array(gzipSync(xml));
  const t0 = process.cpuUsage();
  const doc = await openProject(bytes);
  doc.summary();
  for (let i = 0; i < 5; i++) run(doc, "add_effect", { track: "8", effect: "reverb" });
  await doc.bytes();
  const cpu = process.cpuUsage(t0).user / 1e6;
  console.log(`${(xml.length / 1e6).toFixed(0)} MB set: ${cpu.toFixed(2)} s of CPU`);
  assert.ok(cpu < 2, `${cpu} s`);
});
