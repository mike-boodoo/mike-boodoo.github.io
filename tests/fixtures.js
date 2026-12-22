/* Small project files in the shape the DAWs write them. */
import { gzipSync } from "node:zlib";

let id = 100;
const param = (tag, value, min, max) => `<${tag}><LomId Value="0" /><Manual Value="${value}" />${max === undefined ? "" : `<MidiControllerRange><Min Value="${min}" /><Max Value="${max}" /></MidiControllerRange>`}<AutomationTarget Id="${id++}"><LockEnvelope Value="0" /></AutomationTarget>${max === undefined ? "" : `<ModulationTarget Id="${id++}"><LockEnvelope Value="0" /></ModulationTarget>`}</${tag}>`;
const mixer = (sends, extra = "") => `<Mixer><LomId Value="0" />${extra}${sends === null ? "" : sends.length ? `<Sends>${sends.map((s, i) => `<TrackSendHolder Id="${i}">${param("Send", s, 0.0003162277571, 1)}<Active Value="true" /></TrackSendHolder>`).join("")}</Sends>` : "<Sends />"}${param("Speaker", "true")}${param("Pan", 0, -1, 1)}${param("Volume", 1, 0.0003162277571, 1.99526238)}</Mixer>`;
const track = (tag, tid, name, devices, sends, extra, envelopes = "") => `
<${tag}${tid === null ? "" : ` Id="${tid}"`}><LomId Value="0" /><Name><EffectiveName Value="${name}" /><UserName Value="${name}" /></Name><AutomationEnvelopes><Envelopes>${envelopes}</Envelopes></AutomationEnvelopes>
<DeviceChain>${mixer(sends, extra)}<MainSequencer><ClipSlotList /><MidiControllers><ControllerTargets.0 Id="${id++}" /></MidiControllers></MainSequencer><DeviceChain>${devices ? `<Devices>${devices}</Devices>` : "<Devices />"}<SignalModulations /></DeviceChain></DeviceChain></${tag}>`;
const reverb = () => `<Reverb Id="0"><LomId Value="0" /><On><LomId Value="0" /><KeyMidi><Channel Value="1" /></KeyMidi><Manual Value="false" /><AutomationTarget Id="${id++}"><LockEnvelope Value="0" /></AutomationTarget></On><UserName Value="" /><Pointee Id="${id++}" />${param("DecayTime", 1200, 200, 60000)}${param("RoomType", 2)}${param("MixDirect", 1, 0, 1)}</Reverb>`;

export function liveSet({ withReverb = true, tempoPoints = 1 } = {}) {
  id = 100;
  const tempo = param("Tempo", 120, 60, 200);
  const tempoId = /AutomationTarget Id="(\d+)"/.exec(tempo)[1];
  const points = Array.from({ length: tempoPoints }, (_, i) => `<FloatEvent Id="${i}" Time="${i ? i * 16 : -63072000}" Value="${120 + i}" />`).join("");
  const env = `<AutomationEnvelope Id="0"><EnvelopeTarget><PointeeId Value="${tempoId}" /></EnvelopeTarget><Automation><Events>${points}</Events></Automation></AutomationEnvelope>`;
  const tracks = [
    track("AudioTrack", 8, "Lead Vocals", "", [0.0003162277571]),
    track("MidiTrack", 9, "Keys &amp; Pad", `<Operator Id="0"><On><Manual Value="true" /></On><UserName Value="" /></Operator>`, [0.5]),
    track("MidiTrack", 10, "Empty MIDI", "", [0.0003162277571]),
    track("ReturnTrack", 2, "A-Reverb", withReverb ? reverb() : "", [0.0003162277571]),
  ].join("");
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<Ableton MajorVersion="5" MinorVersion="11.0_433" Creator="Ableton Live 11.3.21"><LiveSet><NextPointeeId Value="5000" /><OverwriteProtectionNumber Value="2819" /><Tracks>${tracks}</Tracks>${track("MasterTrack", null, "Master", "", null, tempo, env)}<Annotation Value="a > b" /></LiveSet></Ableton>
`;
  return { xml, bytes: new Uint8Array(gzipSync(xml)) };
}

export const RPP = [
  `<REAPER_PROJECT 0.1 "7.22/win64" 1700000000`,
  `  <NOTES 0 2`, `    |<not a block`, `  >`,
  `  TEMPO 120 4 4`, `  MASTER_VOLUME 1 0 -1 -1 1`,
  `  <TEMPOENVEX`, `    ACT 0 -1`, `  >`,
  `  <TRACK {AAAAAAAA-0000-0000-0000-000000000001}`, `    NAME "Lead Vocals"`, `    VOLPAN 1 0 -1 -1 1`, `    MUTESOLO 0 0 0`, `    FX 1`,
  `    <ITEM`, `      POSITION 0`, `      NAME take.wav`, `      <SOURCE WAVE`, `        FILE "take.wav"`, `      >`, `    >`, `  >`,
  `  <TRACK {AAAAAAAA-0000-0000-0000-000000000002}`, `    NAME Bass`, `    VOLPAN 0.5 -0.25 -1 -1 1`, `    MUTESOLO 1 0 0`, `    FX 1`, `    AUXRECV 0 0 0.25 0 0 0 0 0 0 -1:U 0 -1 ''`,
  `    <FXCHAIN`, `      SHOW 0`, `      LASTSEL 0`, `      DOCKED 0`,
  `      BYPASS 0 0 0`, `      <JS "guitar/distort" ""`, `        1 2 3 - -`, `      >`, `      FLOATPOS 0 0 0 0`, `      WAK 0 0`,
  `      BYPASS 0 0 0`, `      <VST "VST3: Pro-Q 3 (FabFilter)" "Pro-Q 3.vst3" 0 "Low cut" 756089518{72C4DB717A4D459AB97E51745D84B39D} ""`, `        AAAA/w==`, `      >`, `      WET 0.8 0`, `      WAK 0 0`,
  `    >`, `  >`, `>`, ``,
].join("\r\n");
