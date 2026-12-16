/*
 * Nanofax Studio: a virtual DAW in the browser.
 *
 * Two tracks:
 *   Vocal (audio)  records the microphone through an AudioWorklet, sample-accurate.
 *   Keys  (MIDI)   records notes from the on-screen keyboard, the computer keyboard
 *                  or a MIDI keyboard, and plays them on a small built-in synth.
 *
 * The vocal's insert runs in the cloud DAW (farwire's `studio` service): the take is
 * sent as a WAV, pitch-corrected to a key and scale or to the Keys track's notes, and
 * sent back. Mixdown happens here, in an OfflineAudioContext, so the downloaded mix
 * matches what you hear.
 *
 * The cloud DAW's address: ?studio=https://host on the URL (remembered), or the
 * "Cloud DAW address" box. Default: farwire's own on Render.
 */
(() => {
  "use strict";

  const DEFAULT_CLOUD = "https://farwire-studio.onrender.com";
  const MAX_SECONDS = 300;
  const $ = (id) => document.getElementById(id);

  const query = new URLSearchParams(location.search);
  let cloudUrl = (query.get("studio") || localStorage.getItem("nanofax.studio") || DEFAULT_CLOUD).replace(/\/+$/, "");
  if (query.get("studio")) localStorage.setItem("nanofax.studio", cloudUrl);

  /* ------------------------------------------------------------------ state */

  let ctx = null;
  let master = null;
  let masterAnalyser = null;
  const chains = {};

  const T = {
    bpm: 100,
    playing: false,
    recording: false,
    pos: 0, // seconds, when stopped
    startCtx: 0, // ctx time at which the timeline was at startPos
    startPos: 0,
    recPos: 0, // where the current recording starts on the timeline
    recStartCtx: 0,
    scheduled: [], // sources and voices to stop
    metroNext: 0,
    metroTimer: 0,
    countIn: 0,
  };

  const vocal = {
    raw: null, // AudioBuffer: what was recorded
    tuned: null, // AudioBuffer: what the cloud DAW sent back
    start: 0, // timeline seconds where the take starts
    useTuned: false,
    armed: false,
    mute: false,
    solo: false,
    monitor: false,
    vol: 1,
    pan: 0,
    pitch: null, // { detected: [], corrected: [], step }
    peaks: new Map(), // AudioBuffer -> Float32Array of peaks
  };

  const keys = { notes: [], armed: false, mute: false, solo: false, vol: 0.8, pan: 0, wave: "triangle" };

  const mic = { stream: null, source: null, analyser: null, monitor: null, recorder: null, chunks: [], recPeaks: [], done: null };
  const live = new Map(); // note -> voice
  const open = new Map(); // note -> note being recorded
  let octave = 4;

  /* ------------------------------------------------------------------ helpers */

  let toastTimer = 0;
  function toast(msg, ms = 3200) {
    const el = $("toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), ms);
  }

  function log(msg, cls = "") {
    const li = document.createElement("li");
    li.textContent = msg;
    if (cls) li.className = cls;
    const el = $("log");
    el.appendChild(li);
    while (el.children.length > 40) el.firstChild.remove();
    el.scrollTop = el.scrollHeight;
  }

  function setCloud(state, text) {
    $("cloudDot").className = "dot " + state;
    $("cloudText").textContent = "Cloud DAW: " + text;
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const beat = () => 60 / T.bpm;
  const bar = () => 4 * beat();
  const anySolo = () => vocal.solo || keys.solo;
  const audible = (t) => !t.mute && (!anySolo() || t.solo);

  function press(id, on) {
    $(id).setAttribute("aria-pressed", on ? "true" : "false");
  }

  function noteName(n) {
    return ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"][n % 12] + (Math.floor(n / 12) - 1);
  }

  function download(blob, name) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }

  function stamp() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
  }

  /* ------------------------------------------------------------------ files */

  /** 16-bit PCM WAV from channel arrays. */
  function encodeWav(channels, rate) {
    const n = channels[0].length;
    const ch = channels.length;
    const buf = new ArrayBuffer(44 + n * ch * 2);
    const v = new DataView(buf);
    const str = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
    str(0, "RIFF");
    v.setUint32(4, 36 + n * ch * 2, true);
    str(8, "WAVE");
    str(12, "fmt ");
    v.setUint32(16, 16, true);
    v.setUint16(20, 1, true);
    v.setUint16(22, ch, true);
    v.setUint32(24, rate, true);
    v.setUint32(28, rate * ch * 2, true);
    v.setUint16(32, ch * 2, true);
    v.setUint16(34, 16, true);
    str(36, "data");
    v.setUint32(40, n * ch * 2, true);
    let o = 44;
    for (let i = 0; i < n; i++) {
      for (let c = 0; c < ch; c++) {
        const s = Math.max(-1, Math.min(1, channels[c][i]));
        v.setInt16(o, Math.round(s * 32767), true);
        o += 2;
      }
    }
    return new Blob([buf], { type: "audio/wav" });
  }

  function bufferToWav(b) {
    const chans = [];
    for (let c = 0; c < b.numberOfChannels; c++) chans.push(b.getChannelData(c));
    return encodeWav(chans, b.sampleRate);
  }

  /** Standard MIDI file, format 0, 480 ticks per beat. */
  function encodeMidi(notes, bpm) {
    const ppq = 480;
    const tick = (s) => Math.max(0, Math.round((s * bpm * ppq) / 60));
    const ev = [];
    for (const n of notes) {
      const vel = Math.max(1, Math.min(127, Math.round(n.vel * 127)));
      ev.push({ t: tick(n.start), d: [0x90, n.note, vel], o: 1 });
      ev.push({ t: tick(n.end), d: [0x80, n.note, 0], o: 0 });
    }
    ev.sort((a, b) => a.t - b.t || a.o - b.o);
    const vlq = (x) => {
      const out = [x & 0x7f];
      while ((x >>= 7)) out.unshift((x & 0x7f) | 0x80);
      return out;
    };
    const us = Math.round(60000000 / bpm);
    const track = [0, 0xff, 0x51, 3, (us >> 16) & 255, (us >> 8) & 255, us & 255, 0, 0xff, 0x58, 4, 4, 2, 24, 8];
    let last = 0;
    for (const e of ev) {
      track.push(...vlq(e.t - last), ...e.d);
      last = e.t;
    }
    track.push(0, 0xff, 0x2f, 0);
    const be32 = (x) => [(x >>> 24) & 255, (x >>> 16) & 255, (x >>> 8) & 255, x & 255];
    const bytes = [0x4d, 0x54, 0x68, 0x64, ...be32(6), 0, 0, 0, 1, (ppq >> 8) & 255, ppq & 255, 0x4d, 0x54, 0x72, 0x6b, ...be32(track.length), ...track];
    return new Blob([new Uint8Array(bytes)], { type: "audio/midi" });
  }

  /* ------------------------------------------------------------------ audio graph */

  /** fader -> pan -> mute -> dest. */
  function makeChain(c, dest, track) {
    const fader = c.createGain();
    const pan = c.createStereoPanner();
    const mute = c.createGain();
    fader.connect(pan).connect(mute).connect(dest);
    fader.gain.value = track.vol;
    pan.pan.value = track.pan;
    mute.gain.value = audible(track) ? 1 : 0;
    return { input: fader, fader, pan, mute };
  }

  function applyMix() {
    if (!ctx) return;
    const now = ctx.currentTime;
    for (const [name, t] of [["vocal", vocal], ["keys", keys]]) {
      const ch = chains[name];
      ch.fader.gain.setTargetAtTime(t.vol, now, 0.01);
      ch.pan.pan.setTargetAtTime(t.pan, now, 0.01);
      ch.mute.gain.setTargetAtTime(audible(t) ? 1 : 0, now, 0.01);
    }
    if (mic.monitor) mic.monitor.gain.setTargetAtTime(vocal.monitor ? 1 : 0, now, 0.01);
  }

  /** One synth note. Returns { release(t) } (the note's end) and { kill(t) } (cut it off, even if already released or not started). */
  function synthVoice(c, dest, note, vel, t0, wave) {
    const f = 440 * Math.pow(2, (note - 69) / 12);
    const g = c.createGain();
    const lp = c.createBiquadFilter();
    const o1 = c.createOscillator();
    const o2 = c.createOscillator();
    o1.type = o2.type = wave;
    o1.frequency.value = o2.frequency.value = f;
    o1.detune.value = -6;
    o2.detune.value = 6;
    lp.type = "lowpass";
    lp.Q.value = 0.8;
    o1.connect(lp);
    o2.connect(lp);
    lp.connect(g).connect(dest);
    const peak = 0.16 * (0.35 + 0.65 * vel);
    const bright = Math.min(16000, f * (wave === "sine" ? 24 : 7) * (0.6 + vel));
    lp.frequency.setValueAtTime(bright, t0);
    lp.frequency.exponentialRampToValueAtTime(Math.max(f * 2, bright * 0.45), t0 + 0.5);
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(peak, t0 + 0.006);
    g.gain.setTargetAtTime(peak * 0.55, t0 + 0.01, 0.3);
    o1.start(t0);
    o2.start(t0);
    const stopAt = (t) => {
      for (const o of [o1, o2]) {
        try {
          o.stop(t);
        } catch (_) {
          /* already stopped */
        }
      }
    };
    let released = false;
    return {
      release(t) {
        if (released) return;
        released = true;
        t = Math.max(t, t0 + 0.012);
        g.gain.cancelScheduledValues(t);
        g.gain.setTargetAtTime(0, t, 0.07);
        stopAt(t + 0.6);
      },
      kill(t) {
        released = true;
        g.gain.cancelScheduledValues(t);
        g.gain.setTargetAtTime(0, t, 0.015);
        stopAt(Math.max(t, t0) + 0.1);
      },
    };
  }

  const WORKLET = `
class NanofaxRecorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.on = false; this.startAt = 0; this.stopAt = Infinity;
    this.port.onmessage = (e) => {
      const m = e.data;
      if (m.cmd === "start") { this.on = true; this.startAt = m.at; this.stopAt = Infinity; }
      if (m.cmd === "stop") { this.stopAt = m.at; }
    };
  }
  process(inputs) {
    if (!this.on) return true;
    const inp = inputs[0];
    const len = inp && inp.length ? inp[0].length : 128;
    const t0 = currentTime;
    let from = 0, to = len;
    if (t0 < this.startAt) from = Math.min(len, Math.ceil((this.startAt - t0) * sampleRate));
    if (t0 + len / sampleRate > this.stopAt) to = Math.max(from, Math.floor((this.stopAt - t0) * sampleRate));
    if (to > from) {
      const out = new Float32Array(to - from);
      if (inp && inp.length) {
        for (let c = 0; c < inp.length; c++) {
          const d = inp[c];
          for (let i = from; i < to; i++) out[i - from] += d[i] / inp.length;
        }
      }
      this.port.postMessage(out, [out.buffer]);
    }
    if (t0 + len / sampleRate >= this.stopAt) { this.on = false; this.port.postMessage("done"); }
    return true;
  }
}
registerProcessor("nanofax-recorder", NanofaxRecorder);
`;

  async function openStudio() {
    if (ctx) return;
    ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: "interactive" });
    master = ctx.createGain();
    masterAnalyser = ctx.createAnalyser();
    masterAnalyser.fftSize = 1024;
    master.connect(masterAnalyser).connect(ctx.destination);
    chains.vocal = makeChain(ctx, master, vocal);
    chains.keys = makeChain(ctx, master, keys);
    const url = URL.createObjectURL(new Blob([WORKLET], { type: "application/javascript" }));
    await ctx.audioWorklet.addModule(url);
    URL.revokeObjectURL(url);
    $("start").hidden = true;
    requestAnimationFrame(frame);
    wakeCloud();
  }

  /* ------------------------------------------------------------------ microphone */

  async function listMics() {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const sel = $("micSelect");
    const current = mic.stream?.getAudioTracks()[0]?.getSettings().deviceId || "";
    sel.innerHTML = "";
    const inputs = devices.filter((d) => d.kind === "audioinput");
    if (!inputs.length) sel.innerHTML = '<option value="">No microphone found</option>';
    inputs.forEach((d, i) => {
      const o = document.createElement("option");
      o.value = d.deviceId;
      o.textContent = d.label || `Microphone ${i + 1}`;
      if (d.deviceId === current) o.selected = true;
      sel.appendChild(o);
    });
  }

  async function connectMic(deviceId) {
    await openStudio();
    if (!navigator.mediaDevices?.getUserMedia) {
      toast("This browser can't record audio. Try Chrome, Edge, Firefox or Safari over https.");
      return false;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          deviceId: deviceId ? { exact: deviceId } : undefined,
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          channelCount: 1,
        },
      });
      disconnectMic();
      mic.stream = stream;
      mic.source = ctx.createMediaStreamSource(stream);
      mic.analyser = ctx.createAnalyser();
      mic.analyser.fftSize = 1024;
      mic.monitor = ctx.createGain();
      mic.monitor.gain.value = vocal.monitor ? 1 : 0;
      mic.recorder = new AudioWorkletNode(ctx, "nanofax-recorder", { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
      mic.recorder.port.onmessage = onRecorderMessage;
      const sink = ctx.createGain();
      sink.gain.value = 0;
      mic.source.connect(mic.analyser);
      mic.source.connect(mic.monitor).connect(chains.vocal.input);
      mic.source.connect(mic.recorder).connect(sink).connect(ctx.destination);
      await listMics();
      $("micConnect").textContent = "Connected";
      $("micConnect").setAttribute("aria-pressed", "true");
      if (!vocal.armed) toggleArm("vocal", true);
      return true;
    } catch (e) {
      toast(e.name === "NotAllowedError" ? "Microphone access was blocked. Allow it in the address bar and try again." : `Couldn't open the microphone: ${e.message}`, 5000);
      return false;
    }
  }

  function disconnectMic() {
    if (!mic.stream) return;
    mic.stream.getTracks().forEach((t) => t.stop());
    for (const n of [mic.source, mic.monitor, mic.recorder]) n?.disconnect();
    mic.stream = mic.source = mic.monitor = mic.recorder = null;
  }

  function onRecorderMessage(e) {
    if (e.data === "done") {
      mic.done?.();
      mic.done = null;
      return;
    }
    const chunk = e.data;
    mic.chunks.push(chunk);
    // Peaks for the live waveform: one per 1/200 s.
    const per = Math.max(1, Math.round(ctx.sampleRate / 200));
    for (let i = 0; i < chunk.length; i += per) {
      let m = 0;
      for (let j = i; j < Math.min(chunk.length, i + per); j++) m = Math.max(m, Math.abs(chunk[j]));
      mic.recPeaks.push(m);
    }
  }

  /* ------------------------------------------------------------------ transport */

  function posNow() {
    return T.playing ? T.startPos + (ctx.currentTime - T.startCtx) : T.pos;
  }

  function contentEnd() {
    let end = 0;
    const b = currentVocal();
    if (b) end = Math.max(end, vocal.start + b.duration);
    for (const n of keys.notes) end = Math.max(end, n.end);
    return end;
  }

  function currentVocal() {
    return vocal.useTuned && vocal.tuned ? vocal.tuned : vocal.raw;
  }

  function scheduleFrom(from, t0) {
    const b = currentVocal();
    const replacingVocal = T.recording && vocal.armed;
    if (b && !replacingVocal) {
      const offset = from - vocal.start;
      if (offset < b.duration) {
        const src = ctx.createBufferSource();
        src.buffer = b;
        src.connect(chains.vocal.input);
        src.start(t0 + Math.max(0, -offset), Math.max(0, offset));
        T.scheduled.push({ stop: (t) => src.stop(t) });
      }
    }
    for (const n of keys.notes) {
      if (n.end <= from) continue;
      const start = t0 + Math.max(0, n.start - from);
      const v = synthVoice(ctx, chains.keys.input, n.note, n.vel, start, keys.wave);
      v.release(t0 + (n.end - from));
      T.scheduled.push({ stop: (t) => v.kill(t) });
    }
  }

  function metronome() {
    const ahead = ctx.currentTime + 0.15;
    while (T.metroNext < ahead) {
      const pos = T.startPos + (T.metroNext - T.startCtx);
      const inCountIn = T.recording && pos < T.recPos;
      if ($("metro").checked || inCountIn) {
        const beatIdx = Math.round(pos / beat());
        const accent = ((beatIdx % 4) + 4) % 4 === 0;
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.frequency.value = accent ? 1760 : 1320;
        g.gain.setValueAtTime(0.0001, T.metroNext);
        g.gain.exponentialRampToValueAtTime(accent ? 0.35 : 0.2, T.metroNext + 0.002);
        g.gain.exponentialRampToValueAtTime(0.0001, T.metroNext + 0.05);
        o.connect(g).connect(master);
        o.start(T.metroNext);
        o.stop(T.metroNext + 0.06);
      }
      T.metroNext += beat();
    }
  }

  function startPlayback(from) {
    const t0 = ctx.currentTime + 0.06;
    T.startCtx = t0;
    T.startPos = from;
    T.playing = true;
    scheduleFrom(from, t0);
    // First click on the next beat at or after `from`.
    const firstBeat = Math.ceil(from / beat() - 1e-6) * beat();
    T.metroNext = t0 + (firstBeat - from);
    clearInterval(T.metroTimer);
    metronome();
    T.metroTimer = setInterval(metronome, 25);
    document.body.classList.add("playing");
  }

  function stopSounds() {
    const now = ctx.currentTime;
    for (const s of T.scheduled) {
      try {
        s.stop(now);
      } catch (_) {
        /* already stopped */
      }
    }
    T.scheduled = [];
    clearInterval(T.metroTimer);
  }

  async function play() {
    await openStudio();
    if (ctx.state === "suspended") await ctx.resume();
    if (T.playing) return stop();
    startPlayback(T.pos);
  }

  async function stop() {
    if (!T.playing) return;
    const end = posNow();
    stopSounds();
    T.playing = false;
    T.pos = Math.max(0, end);
    document.body.classList.remove("playing");
    if (T.recording) await finishRecording(end);
    draw();
  }

  function seek(t) {
    if (T.recording) return;
    t = Math.max(0, t);
    if (T.playing) {
      stopSounds();
      startPlayback(t);
    } else {
      T.pos = t;
      draw();
    }
  }

  async function record() {
    await openStudio();
    if (ctx.state === "suspended") await ctx.resume();
    if (T.recording) return stop();
    if (!vocal.armed && !keys.armed) {
      toast("Arm the Vocal or Keys track first (● Arm).");
      return;
    }
    if (vocal.armed && !mic.stream) {
      if (!(await connectMic($("micSelect").value))) return;
    }
    if (T.playing) {
      T.pos = Math.max(0, posNow());
      stopSounds();
      T.playing = false;
    }
    T.recording = true;
    T.recPos = T.pos;
    T.countIn = $("countin").checked ? bar() : 0;
    document.body.classList.add("recording");
    startPlayback(T.recPos - T.countIn);
    T.recStartCtx = T.startCtx + T.countIn;
    if (vocal.armed) {
      mic.chunks = [];
      mic.recPeaks = [];
      mic.recorder.port.postMessage({ cmd: "start", at: T.recStartCtx });
    }
  }

  async function finishRecording(endPos) {
    const now = ctx.currentTime;
    // Close notes still held.
    for (const [note, n] of open) {
      n.end = Math.max(n.start + 0.05, endPos);
      keys.notes.push(n);
      open.delete(note);
    }
    if (vocal.armed && mic.recorder) {
      const done = new Promise((r) => (mic.done = r));
      mic.recorder.port.postMessage({ cmd: "stop", at: now });
      await Promise.race([done, sleep(1500)]);
      const total = mic.chunks.reduce((s, c) => s + c.length, 0);
      if (total > ctx.sampleRate * 0.1) {
        const data = new Float32Array(total);
        let o = 0;
        for (const c of mic.chunks) {
          data.set(c, o);
          o += c.length;
        }
        // What you sang reached the recorder this late after what you heard: the output
        // latency plus the input's. Shift the take earlier by that much.
        const inLat = mic.stream.getAudioTracks()[0]?.getSettings().latency || 0;
        const lat = Math.min(0.5, (ctx.outputLatency || 0) + (ctx.baseLatency || 0) + inLat);
        const skip = Math.min(total - 1, Math.round(lat * ctx.sampleRate));
        const take = data.subarray(skip);
        const b = ctx.createBuffer(1, take.length, ctx.sampleRate);
        b.copyToChannel(take, 0);
        vocal.raw = b;
        vocal.tuned = null;
        vocal.pitch = null;
        vocal.useTuned = false;
        vocal.start = T.recPos;
        updateAB();
        log(`Recorded ${b.duration.toFixed(1)} s of vocal at ${noteTime(T.recPos)}.`);
        if (b.duration > MAX_SECONDS) toast(`The take is over ${MAX_SECONDS / 60} minutes; the cloud DAW tunes takes up to that long.`, 5000);
      }
      mic.chunks = [];
      mic.recPeaks = [];
    }
    T.recording = false;
    document.body.classList.remove("recording");
    updateButtons();
  }

  function noteTime(s) {
    const b = Math.floor(s / bar()) + 1;
    const bt = Math.floor((s % bar()) / beat()) + 1;
    return `bar ${b}.${bt}`;
  }

  /* ------------------------------------------------------------------ keys */

  function noteOn(note, vel = 0.8) {
    if (!ctx || note < 0 || note > 127) return;
    if (ctx.state === "suspended") ctx.resume();
    if (live.has(note)) noteOff(note);
    live.set(note, synthVoice(ctx, chains.keys.input, note, vel, ctx.currentTime, keys.wave));
    if (T.recording && keys.armed) open.set(note, { note, vel, start: Math.max(T.recPos, posNow()), end: 0 });
    pianoLight(note, true);
  }

  function noteOff(note) {
    const v = live.get(note);
    if (v) v.release(ctx.currentTime);
    live.delete(note);
    const n = open.get(note);
    if (n) {
      n.end = Math.max(n.start + 0.05, posNow());
      keys.notes.push(n);
      open.delete(note);
      updateButtons();
    }
    pianoLight(note, false);
  }

  function buildPiano() {
    const el = $("piano");
    el.innerHTML = "";
    const base = 12 * (octave + 1);
    const whites = [];
    for (let n = base; n <= base + 24; n++) {
      if ([1, 3, 6, 8, 10].includes(n % 12)) continue;
      const w = document.createElement("div");
      w.className = "w";
      w.dataset.note = n;
      if (n % 12 === 0) w.innerHTML = `<span>${noteName(n)}</span>`;
      el.appendChild(w);
      whites.push(n);
    }
    const ww = 100 / whites.length;
    for (let n = base; n <= base + 24; n++) {
      if (![1, 3, 6, 8, 10].includes(n % 12)) continue;
      const left = whites.indexOf(n - 1);
      const b = document.createElement("div");
      b.className = "b";
      b.dataset.note = n;
      b.style.left = `calc(${(left + 1) * ww}% - ${ww * 0.32}%)`;
      b.style.width = `${ww * 0.64}%`;
      el.appendChild(b);
    }
    $("octLabel").textContent = "C" + octave;
    for (const n of live.keys()) pianoLight(n, true);
  }

  function pianoLight(note, on) {
    const k = $("piano").querySelector(`[data-note="${note}"]`);
    if (k) k.classList.toggle("on", on);
  }

  function setupPiano() {
    const el = $("piano");
    let held = null;
    let pointer = null;
    const keyAt = (x, y) => {
      const t = document.elementFromPoint(x, y);
      return t && t.dataset && t.dataset.note ? t : t?.parentElement?.dataset?.note ? t.parentElement : null;
    };
    const velAt = (k, y) => {
      const r = k.getBoundingClientRect();
      return Math.max(0.25, Math.min(1, 0.35 + (0.65 * (y - r.top)) / r.height));
    };
    el.addEventListener("pointerdown", async (e) => {
      await openStudio();
      const k = keyAt(e.clientX, e.clientY);
      if (!k) return;
      pointer = e.pointerId;
      held = +k.dataset.note;
      noteOn(held, velAt(k, e.clientY));
      e.preventDefault();
    });
    window.addEventListener("pointermove", (e) => {
      if (e.pointerId !== pointer || held === null) return;
      const k = keyAt(e.clientX, e.clientY);
      if (k && +k.dataset.note !== held) {
        noteOff(held);
        held = +k.dataset.note;
        noteOn(held, velAt(k, e.clientY));
      }
    });
    const up = (e) => {
      if (e.pointerId !== pointer) return;
      if (held !== null) noteOff(held);
      held = pointer = null;
    };
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  }

  const KEYMAP = "awsedftgyhujk";

  function typing(e) {
    const t = e.target;
    return t && (t.tagName === "INPUT" || t.tagName === "SELECT" || t.tagName === "TEXTAREA") && t.type !== "range" && t.type !== "checkbox";
  }

  function setupKeyboard() {
    const down = new Map();
    window.addEventListener("keydown", async (e) => {
      if (typing(e) || e.metaKey || e.ctrlKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (e.code === "Space") {
        // A focused button would also take the space as a click.
        e.preventDefault();
        if (e.target instanceof HTMLButtonElement) e.target.blur();
        if (!e.repeat) T.recording ? stop() : play();
        return;
      }
      if (e.repeat) return;
      if (k === "r") return record();
      if (e.key === "Home") return seek(0);
      if (k === "z" || k === "x") return shiftOctave(k === "z" ? -1 : 1);
      const i = KEYMAP.indexOf(k);
      if (i >= 0 && !down.has(k)) {
        await openStudio();
        const note = 12 * (octave + 1) + i;
        down.set(k, note);
        noteOn(note, 0.8);
      }
    });
    window.addEventListener("keyup", (e) => {
      if (e.code === "Space" && !typing(e)) e.preventDefault();
      const k = e.key.toLowerCase();
      if (down.has(k)) {
        noteOff(down.get(k));
        down.delete(k);
      }
    });
    window.addEventListener("blur", () => {
      for (const n of down.values()) noteOff(n);
      down.clear();
    });
  }

  function shiftOctave(d) {
    octave = Math.max(1, Math.min(6, octave + d));
    buildPiano();
  }

  /* Web MIDI: asked for only when the person opens the MIDI input list. */
  let midiAccess = null;
  let midiInput = null;
  async function setupMidi() {
    if (midiAccess || !navigator.requestMIDIAccess) return;
    try {
      midiAccess = await navigator.requestMIDIAccess();
    } catch (_) {
      toast("MIDI access was refused.");
      return;
    }
    const fill = () => {
      const sel = $("midiIn");
      const cur = sel.value;
      sel.innerHTML = '<option value="">MIDI in: none</option>';
      for (const i of midiAccess.inputs.values()) {
        const o = document.createElement("option");
        o.value = i.id;
        o.textContent = "MIDI in: " + i.name;
        sel.appendChild(o);
      }
      sel.value = cur;
      if (!cur && midiAccess.inputs.size) {
        sel.value = midiAccess.inputs.values().next().value.id;
        useMidiInput(sel.value);
      }
    };
    midiAccess.onstatechange = fill;
    fill();
  }

  async function useMidiInput(id) {
    if (midiInput) midiInput.onmidimessage = null;
    midiInput = id && midiAccess ? midiAccess.inputs.get(id) : null;
    if (!midiInput) return;
    await openStudio();
    midiInput.onmidimessage = (m) => {
      const [st, d1, d2] = m.data;
      const type = st & 0xf0;
      if (type === 0x90 && d2 > 0) noteOn(d1, d2 / 127);
      else if (type === 0x80 || (type === 0x90 && d2 === 0)) noteOff(d1);
    };
    toast("Playing the Keys track from " + midiInput.name);
  }

  /* ------------------------------------------------------------------ cloud DAW */

  async function fetchTimeout(url, opts = {}, ms = 10000) {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), ms);
    try {
      return await fetch(url, { ...opts, signal: ac.signal });
    } finally {
      clearTimeout(t);
    }
  }

  let wakePromise = null;
  /** Free hosts sleep; the first request wakes them, which takes up to a minute. */
  function wakeCloud() {
    if (wakePromise) return wakePromise;
    wakePromise = (async () => {
      setCloud("wait", "connecting…");
      const until = Date.now() + 100000;
      let first = true;
      while (Date.now() < until) {
        try {
          const r = await fetchTimeout(cloudUrl + "/healthz", { cache: "no-store" }, 15000);
          if (r.ok) {
            setCloud("ok", "online");
            return true;
          }
        } catch (_) {
          /* asleep or unreachable */
        }
        if (first) {
          setCloud("wait", "waking up (up to a minute)…");
          first = false;
        }
        await sleep(3000);
      }
      setCloud("bad", "unreachable");
      return false;
    })().finally(() => setTimeout(() => (wakePromise = null), 1000));
    return wakePromise;
  }

  function fxSettings() {
    return {
      follow: $("follow").value,
      key: $("key").value,
      scale: $("scale").value,
      speed: +$("speed").value,
      amount: +$("amount").value,
      transpose: +$("transpose").value,
      reverb: +$("reverb").value,
    };
  }

  async function tune() {
    if (!vocal.raw) return toast("Record a vocal first.");
    if (vocal.raw.duration > MAX_SECONDS) return toast(`The cloud DAW tunes takes up to ${MAX_SECONDS / 60} minutes long.`);
    const s = fxSettings();
    const form = new FormData();
    if (s.follow === "midi") {
      const from = vocal.start;
      const to = vocal.start + vocal.raw.duration;
      const lines = keys.notes
        .filter((n) => n.end > from && n.start < to)
        .map((n) => `${(n.start - from).toFixed(4)} ${(n.end - from).toFixed(4)} ${n.note}`);
      if (!lines.length) return toast("The Keys track has no notes under the vocal. Record some, or follow a key and scale.", 5000);
      form.append("notes", lines.join("\n"));
    }
    form.append("audio", encodeWav([vocal.raw.getChannelData(0)], vocal.raw.sampleRate), "vocal.wav");
    const q = new URLSearchParams({
      follow: s.follow,
      key: s.key,
      scale: s.scale,
      speed: s.speed,
      amount: s.amount,
      transpose: s.transpose,
      reverb: s.reverb,
      room: 0.6,
    });
    const btn = $("tune");
    btn.disabled = true;
    btn.querySelector("span").textContent = "Tuning…";
    const target = s.follow === "midi" ? "the Keys track's notes" : `${s.key} ${$("scale").selectedOptions[0].textContent.toLowerCase()}`;
    log(`Sending ${vocal.raw.duration.toFixed(1)} s of vocal to the cloud DAW (auto-tune to ${target}).`);
    try {
      if (!(await wakeCloud())) throw new Error(`the cloud DAW at ${cloudUrl} didn't answer`);
      const sent = performance.now();
      let r;
      for (let attempt = 0; ; attempt++) {
        r = await fetchTimeout(`${cloudUrl}/v1/autotune?${q}`, { method: "POST", body: form }, 180000);
        if (r.status !== 503 || attempt >= 4) break;
        log("The cloud DAW is busy; trying again in a few seconds…");
        await sleep(4000);
      }
      if (!r.ok) throw new Error((await r.text()).trim() || `HTTP ${r.status}`);
      const report = Object.fromEntries(
        (r.headers.get("X-Studio-Report") || "")
          .split(";")
          .map((p) => p.trim().split("="))
          .filter((p) => p.length === 2)
          .map(([k, v]) => [k, +v])
      );
      const pitch = r.headers.get("X-Studio-Pitch");
      const buf = await ctx.decodeAudioData(await r.arrayBuffer());
      vocal.tuned = buf;
      vocal.useTuned = true;
      vocal.pitch = pitch
        ? {
            step: report.pitch_step || 0.02,
            detected: pitch.split(",").map((p) => +p.split(":")[0]),
            corrected: pitch.split(",").map((p) => +p.split(":")[1]),
          }
        : null;
      updateAB();
      log(
        `Done in ${((performance.now() - sent) / 1000).toFixed(1)} s. Singing on ${Math.round((report.voiced || 0) * 100)}% of the take, ` +
          `on average ${Math.round(report.error_cents || 0)} cents off; moved ${Math.round(report.shift_cents || 0)} cents.`,
        "ok"
      );
      setCloud("ok", "online");
      restartIfPlaying();
    } catch (e) {
      const msg = e.name === "AbortError" ? "the cloud DAW took too long" : e.message;
      log(`Couldn't tune: ${msg}`, "bad");
      if (e instanceof TypeError) setCloud("bad", "unreachable");
    } finally {
      btn.querySelector("span").textContent = "Tune in the cloud";
      updateButtons();
    }
  }

  function restartIfPlaying() {
    if (T.playing && !T.recording) {
      const p = posNow();
      stopSounds();
      startPlayback(p);
    }
    draw();
  }

  function updateAB() {
    press("abRaw", !vocal.useTuned);
    press("abTuned", vocal.useTuned);
    $("abTuned").disabled = !vocal.tuned;
    updateButtons();
  }

  /* ------------------------------------------------------------------ export */

  async function renderMix() {
    const sr = ctx.sampleRate;
    const len = contentEnd() + 0.8;
    const off = new OfflineAudioContext(2, Math.ceil(len * sr), sr);
    const m = off.createGain();
    m.connect(off.destination);
    const vc = makeChain(off, m, vocal);
    const kc = makeChain(off, m, keys);
    const b = currentVocal();
    if (b) {
      const src = off.createBufferSource();
      src.buffer = b;
      src.connect(vc.input);
      src.start(vocal.start);
    }
    for (const n of keys.notes) synthVoice(off, kc.input, n.note, n.vel, n.start, keys.wave).release(n.end);
    const out = await off.startRendering();
    // Never clip: bring a hot mix down to just under full scale.
    let peak = 0;
    for (let c = 0; c < out.numberOfChannels; c++) {
      const d = out.getChannelData(c);
      for (let i = 0; i < d.length; i++) peak = Math.max(peak, Math.abs(d[i]));
    }
    if (peak > 0.98) {
      for (let c = 0; c < out.numberOfChannels; c++) {
        const d = out.getChannelData(c);
        for (let i = 0; i < d.length; i++) d[i] *= 0.98 / peak;
      }
    }
    return out;
  }

  async function downloadMix() {
    if (!contentEnd()) return toast("Nothing recorded yet.");
    $("dlMix").disabled = true;
    try {
      const mix = await renderMix();
      download(bufferToWav(mix), `nanofax-mix-${stamp()}.wav`);
      log(`Mix downloaded (${mix.duration.toFixed(1)} s, ${vocal.useTuned && vocal.tuned ? "tuned" : "original"} vocal).`, "ok");
    } finally {
      updateButtons();
    }
  }

  function downloadVocal() {
    const b = currentVocal();
    if (!b) return toast("No vocal recorded yet.");
    download(bufferToWav(b), `nanofax-vocal-${vocal.useTuned ? "tuned" : "original"}-${stamp()}.wav`);
  }

  function downloadMidi() {
    if (!keys.notes.length) return toast("No notes recorded yet.");
    download(encodeMidi(keys.notes, T.bpm), `nanofax-keys-${stamp()}.mid`);
  }

  function updateButtons() {
    const has = !!(vocal.raw || keys.notes.length);
    $("dlMix").disabled = !has;
    $("dlVocal").disabled = !vocal.raw;
    $("dlMidi").disabled = !keys.notes.length;
    $("tune").disabled = !vocal.raw || T.recording;
    $("vHint").hidden = !!vocal.raw || T.recording;
    $("kHint").hidden = keys.notes.length > 0 || open.size > 0;
  }

  /* ------------------------------------------------------------------ drawing */

  function viewSeconds() {
    const p = ctx ? posNow() : T.pos;
    return Math.max(16, contentEnd() + 2, p + 2);
  }

  function fitCanvas(c) {
    const dpr = window.devicePixelRatio || 1;
    const w = c.clientWidth;
    const h = c.clientHeight;
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
      c.width = Math.round(w * dpr);
      c.height = Math.round(h * dpr);
    }
    const g = c.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    return { g, w, h };
  }

  function grid(g, w, h, pps) {
    for (let b = 0, x = 0; x < w; b++) {
      x = b * bar() * pps;
      g.fillStyle = "rgba(255,255,255,0.06)";
      g.fillRect(Math.round(x), 0, 1, h);
      for (let k = 1; k < 4; k++) {
        g.fillStyle = "rgba(255,255,255,0.025)";
        g.fillRect(Math.round(x + k * beat() * pps), 0, 1, h);
      }
    }
  }

  function peaksOf(b) {
    if (vocal.peaks.has(b)) return vocal.peaks.get(b);
    const per = Math.max(1, Math.round(b.sampleRate / 200));
    const n = Math.ceil(b.length / per);
    const p = new Float32Array(n);
    for (let c = 0; c < b.numberOfChannels; c++) {
      const d = b.getChannelData(c);
      for (let i = 0; i < n; i++) {
        let m = p[i];
        const end = Math.min(d.length, (i + 1) * per);
        for (let j = i * per; j < end; j++) {
          const a = Math.abs(d[j]);
          if (a > m) m = a;
        }
        p[i] = m;
      }
    }
    vocal.peaks.set(b, p);
    return p;
  }

  function drawWave(g, peaks, x0, pps, h, color) {
    const mid = h / 2;
    g.fillStyle = color;
    const perPx = 200 / pps; // peaks per pixel
    const w = peaks.length / perPx;
    for (let x = 0; x < w; x++) {
      let m = 0;
      const from = Math.floor(x * perPx);
      const to = Math.max(from + 1, Math.floor((x + 1) * perPx));
      for (let i = from; i < to && i < peaks.length; i++) m = Math.max(m, peaks[i]);
      const y = Math.max(0.5, Math.min(1, m * 1.4) * (mid - 8));
      g.fillRect(x0 + x, mid - y, 1, y * 2);
    }
  }

  function draw() {
    const vs = viewSeconds();
    // Ruler.
    {
      const { g, w, h } = fitCanvas($("ruler"));
      const pps = w / vs;
      g.font = "10px JetBrains Mono, monospace";
      for (let b = 0; b * bar() < vs; b++) {
        const x = b * bar() * pps;
        g.fillStyle = "rgba(255,255,255,0.25)";
        g.fillRect(Math.round(x), h - 10, 1, 10);
        if (pps * bar() > 28 || b % 2 === 0) {
          g.fillStyle = "#8b90a3";
          g.fillText(String(b + 1), x + 4, 12);
        }
      }
    }
    // Vocal lane.
    {
      const { g, w, h } = fitCanvas($("vCanvas"));
      const pps = w / vs;
      grid(g, w, h, pps);
      const b = currentVocal();
      if (T.recording && vocal.armed) {
        drawWave(g, mic.recPeaks, T.recPos * pps, pps, h, "rgba(255,77,109,0.85)");
      } else if (b) {
        const x0 = vocal.start * pps;
        g.fillStyle = "rgba(255,139,209,0.07)";
        g.fillRect(x0, 4, b.duration * pps, h - 8);
        const showPitch = vocal.useTuned && vocal.pitch;
        drawWave(g, peaksOf(b), x0, pps, h, showPitch ? "rgba(255,139,209,0.32)" : "rgba(255,139,209,0.75)");
        if (showPitch) drawPitch(g, x0, pps, h);
      }
    }
    // Keys lane.
    {
      const { g, w, h } = fitCanvas($("kCanvas"));
      const pps = w / vs;
      grid(g, w, h, pps);
      const all = [...keys.notes, ...[...open.values()].map((n) => ({ ...n, end: Math.max(n.start + 0.02, posNow()) }))];
      if (all.length) {
        let lo = Math.min(...all.map((n) => n.note)) - 2;
        let hi = Math.max(...all.map((n) => n.note)) + 2;
        if (hi - lo < 14) {
          const c = (hi + lo) / 2;
          lo = c - 7;
          hi = c + 7;
        }
        const rowH = (h - 12) / (hi - lo + 1);
        for (const n of all) {
          const y = 6 + (hi - n.note) * rowH;
          g.fillStyle = `rgba(124,242,255,${0.45 + 0.5 * n.vel})`;
          g.fillRect(n.start * pps, y, Math.max(2, (n.end - n.start) * pps - 1), Math.max(2, rowH - 1));
        }
      }
    }
    // Playhead and clock.
    const p = ctx ? posNow() : T.pos;
    const lane = $("vCanvas");
    const x = (Math.max(0, p) / vs) * lane.clientWidth;
    $("playhead").style.transform = `translateX(${x}px)`;
    $("clock").textContent = clockText(p);
  }

  /** Sung (dashed) and corrected (solid) pitch over the vocal, on a log scale. */
  function drawPitch(g, x0, pps, h) {
    const { detected, corrected, step } = vocal.pitch;
    const all = detected.concat(corrected).filter((v) => v > 0);
    if (!all.length) return;
    const m = (hz) => 69 + 12 * Math.log2(hz / 440);
    let lo = Math.min(...all.map(m)) - 1;
    let hi = Math.max(...all.map(m)) + 1;
    if (hi - lo < 12) {
      const c = (hi + lo) / 2;
      lo = c - 6;
      hi = c + 6;
    }
    const y = (hz) => 8 + (1 - (m(hz) - lo) / (hi - lo)) * (h - 16);
    const line = (arr, color, width) => {
      g.strokeStyle = color;
      g.lineWidth = width;
      g.beginPath();
      let pen = false;
      arr.forEach((hz, i) => {
        if (hz <= 0) return (pen = false);
        const px = x0 + i * step * pps;
        pen ? g.lineTo(px, y(hz)) : g.moveTo(px, y(hz));
        pen = true;
      });
      g.stroke();
    };
    g.setLineDash([3, 3]);
    line(detected, "rgba(238,240,246,0.55)", 1);
    g.setLineDash([]);
    line(corrected, "#ffffff", 2);
  }

  function clockText(p) {
    const neg = p < 0;
    const a = Math.abs(p);
    const b = Math.floor(a / bar());
    const bt = Math.floor((a % bar()) / beat());
    const tk = Math.floor(((a % beat()) / beat()) * 1000);
    const mm = String(Math.floor(a / 60)).padStart(2, "0");
    const ss = (a % 60).toFixed(1).padStart(4, "0");
    return neg ? `count-in −${bt + 1}` : `${b + 1}.${bt + 1}.${String(tk).padStart(3, "0")} · ${mm}:${ss}`;
  }

  function level(an) {
    if (!an) return 0;
    const d = new Float32Array(an.fftSize);
    an.getFloatTimeDomainData(d);
    let m = 0;
    for (let i = 0; i < d.length; i++) m = Math.max(m, Math.abs(d[i]));
    const db = 20 * Math.log10(m + 1e-6);
    return Math.max(0, Math.min(1, (db + 60) / 60));
  }

  function frame() {
    $("micMeter").style.width = `${level(mic.analyser) * 100}%`;
    $("masterMeter").style.width = `${level(masterAnalyser) * 100}%`;
    if (T.playing) {
      // Stop at the end, unless recording.
      if (!T.recording && posNow() > contentEnd() + 0.6 && contentEnd() > 0) {
        stop();
        T.pos = 0;
      }
      draw();
    }
    requestAnimationFrame(frame);
  }

  /* ------------------------------------------------------------------ wiring */

  function toggleArm(which, on) {
    const t = which === "vocal" ? vocal : keys;
    if (T.recording) return toast("Stop recording first.");
    t.armed = on ?? !t.armed;
    press(which === "vocal" ? "vArm" : "kArm", t.armed);
  }

  function bindTrack(prefix, t) {
    $(prefix + "Mute").onclick = () => {
      t.mute = !t.mute;
      press(prefix + "Mute", t.mute);
      applyMix();
    };
    $(prefix + "Solo").onclick = () => {
      t.solo = !t.solo;
      press(prefix + "Solo", t.solo);
      applyMix();
    };
    $(prefix + "Vol").oninput = (e) => {
      t.vol = +e.target.value;
      applyMix();
    };
    $(prefix + "Pan").oninput = (e) => {
      t.pan = +e.target.value;
      applyMix();
    };
    $(prefix + "Pan").ondblclick = (e) => {
      e.target.value = 0;
      t.pan = 0;
      applyMix();
    };
  }

  const PRESETS = {
    robot: { speed: 0, amount: 1 },
    pop: { speed: 25, amount: 1 },
    natural: { speed: 120, amount: 0.8 },
  };

  function syncFx() {
    $("speedOut").textContent = `${$("speed").value} ms`;
    $("amountOut").textContent = `${Math.round($("amount").value * 100)}%`;
    const tr = +$("transpose").value;
    $("transOut").textContent = `${tr > 0 ? "+" : ""}${tr} st`;
    $("revOut").textContent = `${Math.round($("reverb").value * 100)}%`;
    const midi = $("follow").value === "midi";
    $("keyField").hidden = midi;
    $("scaleField").hidden = midi;
  }

  function seekFromEvent(e, el) {
    const r = el.getBoundingClientRect();
    seek(((e.clientX - r.left) / r.width) * viewSeconds());
  }

  function init() {
    $("open").onclick = () => openStudio().catch((e) => toast("Couldn't start audio: " + e.message, 6000));
    $("play").onclick = () => (T.recording ? stop() : play());
    $("record").onclick = record;
    $("rewind").onclick = () => seek(0);
    $("bpm").onchange = (e) => {
      T.bpm = Math.max(40, Math.min(240, +e.target.value || 100));
      e.target.value = T.bpm;
      draw();
    };

    $("micConnect").onclick = () => connectMic($("micSelect").value);
    $("micSelect").onchange = (e) => mic.stream && connectMic(e.target.value);
    $("vArm").onclick = () => toggleArm("vocal");
    $("kArm").onclick = () => toggleArm("keys");
    $("vMon").onclick = () => {
      vocal.monitor = !vocal.monitor;
      press("vMon", vocal.monitor);
      if (vocal.monitor) toast("Monitoring on: wear headphones, or the speakers feed back into the mic.");
      applyMix();
    };
    bindTrack("v", vocal);
    bindTrack("k", keys);
    $("kWave").onchange = (e) => {
      keys.wave = e.target.value;
      restartIfPlaying();
    };
    $("kClear").onclick = () => {
      if (T.recording) return;
      if (keys.notes.length && !confirm("Clear every note on the Keys track?")) return;
      keys.notes = [];
      updateButtons();
      restartIfPlaying();
    };
    $("midiIn").addEventListener("pointerdown", setupMidi);
    $("midiIn").addEventListener("focus", setupMidi);
    $("midiIn").onchange = (e) => useMidiInput(e.target.value);

    $("abRaw").onclick = () => {
      vocal.useTuned = false;
      updateAB();
      restartIfPlaying();
    };
    $("abTuned").onclick = () => {
      if (!vocal.tuned) return;
      vocal.useTuned = true;
      updateAB();
      restartIfPlaying();
    };
    for (const id of ["speed", "amount", "transpose", "reverb", "follow"]) $(id).addEventListener("input", syncFx);
    document.querySelectorAll("[data-preset]").forEach((b) => {
      b.onclick = () => {
        const p = PRESETS[b.dataset.preset];
        $("speed").value = p.speed;
        $("amount").value = p.amount;
        syncFx();
      };
    });
    $("tune").onclick = tune;

    $("cloudUrl").value = cloudUrl;
    $("cloudForm").onsubmit = (e) => {
      e.preventDefault();
      const v = $("cloudUrl").value.trim().replace(/\/+$/, "");
      if (!/^https?:\/\//.test(v)) return toast("Enter an address starting with https://");
      cloudUrl = v;
      if (v === DEFAULT_CLOUD) localStorage.removeItem("nanofax.studio");
      else localStorage.setItem("nanofax.studio", v);
      wakePromise = null;
      wakeCloud();
    };

    $("dlMix").onclick = downloadMix;
    $("dlVocal").onclick = () => {
      $("dlVocal").closest("details").open = false;
      downloadVocal();
    };
    $("dlMidi").onclick = () => {
      $("dlMidi").closest("details").open = false;
      downloadMidi();
    };

    $("ruler").addEventListener("pointerdown", (e) => seekFromEvent(e, $("ruler")));
    $("vLane").addEventListener("pointerdown", (e) => seekFromEvent(e, $("vCanvas")));
    $("kLane").addEventListener("pointerdown", (e) => seekFromEvent(e, $("kCanvas")));

    setupPiano();
    setupKeyboard();
    buildPiano();
    $("octDown").onclick = () => shiftOctave(-1);
    $("octUp").onclick = () => shiftOctave(1);
    syncFx();
    updateButtons();
    window.addEventListener("resize", draw);
    navigator.mediaDevices?.addEventListener?.("devicechange", () => mic.stream && listMics());
    draw();
  }

  init();
})();
