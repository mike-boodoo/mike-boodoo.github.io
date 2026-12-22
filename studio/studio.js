/* The DAW agent page: the project list, and one open project with its agent and tracks.
   Only this file and the HTML and CSS are about the page; api.js is the part an app reuses. */
import { mountShell, esc, toast } from "/assets/shell.js";
import { backend } from "/assets/backend.js";
import { SUPABASE_URL, SUPABASE_ANON_KEY } from "/assets/config.js";
import { DAW_NAMES, EXTENSIONS } from "../supabase/functions/daw/core/daw.js";
import { createCloudStudio } from "./api.js";
import { createLocalStudio } from "./local.js";

const studio = backend.mode === "supabase" ? createCloudStudio({ supabase: backend.client, url: SUPABASE_URL, anonKey: SUPABASE_ANON_KEY }) : createLocalStudio();

mountShell();
const $ = (id) => document.getElementById(id);
const cloud = studio.mode === "cloud";
let current = null; // { project, summary }
let busy = false;

/* ---------------------------------------------------------------- Projects */

async function showHome() {
  current = null;
  $("home").hidden = false;
  $("project").hidden = true;
  const locked = cloud && !backend.user();
  $("homeNote").hidden = cloud && !locked;
  $("homeNote").textContent = cloud
    ? "Sign in to upload a project. Sign in with the same account on your phone to edit it there."
    : "Demo: projects stay in this browser, so one uploaded on a computer won't show up on your phone, and only simple commands work. The real agent starts once the site's backend is connected.";
  $("drop").hidden = locked;
  let items = [];
  try {
    items = locked ? [] : await studio.list();
  } catch (e) {
    toast(e.message, 5000);
  }
  $("listTitle").hidden = !items.length;
  $("list").innerHTML = items
    .map((p) => `<div class="card item" data-id="${esc(p.id)}">
      <button class="open" type="button"><b>${esc(p.name)}</b><span class="muted small">${esc(DAW_NAMES[p.format])} · changed ${esc(new Date(p.updated_at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }))}</span></button>
      <button class="btn small ghost delete" type="button" aria-label="Delete ${esc(p.name)}">Delete</button></div>`)
    .join("");
}

$("list").onclick = async (e) => {
  const item = e.target.closest(".item");
  if (!item) return;
  if (e.target.closest(".open")) location.hash = item.dataset.id;
  if (e.target.closest(".delete") && confirm("Delete this project and all its versions? This can't be undone."))
    await studio.remove(item.dataset.id).catch((err) => toast(err.message, 5000)).then(showHome);
};

async function upload(file) {
  if (!file || busy) return;
  busy = true;
  $("dropTitle").textContent = `Uploading ${file.name}…`;
  try {
    if (file.size > 10 * 1024 * 1024) throw new Error("That file is over 10 MB. Upload the project file itself, not the folder with its audio.");
    const name = file.name.replace(/\.(als|rpp)$/i, "").slice(0, 200) || "Untitled";
    location.hash = await studio.upload(name, new Uint8Array(await file.arrayBuffer()));
  } catch (e) {
    toast(e.message, 6000);
  } finally {
    busy = false;
    $("dropTitle").textContent = "Upload a project";
    $("file").value = "";
  }
}
$("file").onchange = (e) => upload(e.target.files[0]);
for (const type of ["dragover", "dragleave", "drop"])
  $("drop").addEventListener(type, (e) => {
    e.preventDefault();
    $("drop").classList.toggle("over", type === "dragover");
    if (type === "drop") upload(e.dataTransfer.files[0]);
  });

/* ---------------------------------------------------------------- One project */

const db = (v) => (v === null ? "off" : `${v > 0 ? "+" : ""}${v} dB`);

function show(state) {
  current = { project: state.project, summary: state.summary };
  const { project, summary } = current;
  $("home").hidden = true;
  $("project").hidden = false;
  $("name").textContent = project.name;
  const edits = project.versions.length - 1;
  const real = summary.tracks.filter((t) => t.type !== "master");
  $("facts").textContent = [summary.daw, summary.tempo && `${summary.tempo} BPM`, `${real.length} track${real.length === 1 ? "" : "s"}`, edits ? `${edits} change${edits === 1 ? "" : "s"}` : "no changes yet"].filter(Boolean).join(" · ");
  $("undo").disabled = !edits;
  $("undo").title = edits ? `Undo: ${project.versions.at(-1).note}` : "";

  $("tracks").innerHTML = summary.tracks
    .map((t) => `<article class="card track${t.muted ? " muted-track" : ""}" data-id="${esc(t.id)}">
      <div class="title"><b>${esc(t.name)}</b>${t.type === "master" ? "" : `<button class="btn small ghost" type="button" data-do="mute" aria-pressed="${t.muted}">${t.muted ? "Unmute" : "Mute"}</button>`}</div>
      <div class="fader"><input type="range" min="-60" max="6" step="0.5" value="${t.volume_db ?? -60}" aria-label="${esc(t.name)} volume" /><output>${db(t.volume_db)}</output></div>
      <div class="fx">${t.effects.map((f) => `<button type="button" class="chip${f.on ? " on" : ""}" data-do="fx" data-n="${f.number}" aria-pressed="${f.on}" title="Turn ${f.on ? "off" : "on"}">${esc(f.name)}</button>`).join("")}
        ${summary.can_add.length ? `<select aria-label="Add an effect to ${esc(t.name)}"><option value="">Add effect</option>${summary.can_add.map((e) => `<option>${esc(e)}</option>`).join("")}</select>` : ""}</div>
    </article>`)
    .join("");

  $("chat").innerHTML = project.chat.length ? "" : `<p class="assistant">Tell me what to change in “${esc(project.name)}”.</p>`;
  for (const m of project.chat) say(m.role, m.text);
  const pick = real.find((t) => /vo[cx]/i.test(t.name)) || real[0];
  const ideas = !pick || project.chat.length ? [] : [summary.can_add.includes("reverb") && `Add reverb to ${pick.name}`, `Turn ${pick.name} down 2 dB`, `Mute ${pick.name}`].filter(Boolean);
  $("ideas").innerHTML = ideas.map((i) => `<button type="button" class="chip">${esc(i)}</button>`).join("");
}

function say(kind, text) {
  const p = document.createElement("p");
  p.className = kind;
  p.textContent = text;
  $("chat").append(p);
  $("chat").scrollTop = $("chat").scrollHeight;
  return p;
}

/* One thing at a time: controls are off while a change is being made. */
async function working(work) {
  if (busy) return;
  busy = true;
  const at = current?.project.id;
  const controls = [...$("project").querySelectorAll("button, input, select")].filter((c) => c.id !== "back" && !c.disabled);
  controls.forEach((c) => (c.disabled = true));
  try {
    const state = await work();
    controls.forEach((c) => (c.disabled = false));
    if (state && current?.project.id === at) show(state);
    return true;
  } catch (e) {
    controls.forEach((c) => (c.disabled = false));
    if (current?.project.id === at) {
      show(current); // put the controls back to what the file says
      return e;
    }
  } finally {
    busy = false;
  }
}
const edit = async (work) => {
  const done = await working(work);
  if (done instanceof Error) toast(done.message, 6000);
};
const call = (tool, input) => edit(async () => {
  const state = await studio.call(current.project.id, tool, input);
  toast(state.result, 4000);
  return state;
});

$("tracks").onclick = (e) => {
  const b = e.target.closest("button[data-do]");
  if (!b) return;
  const track = b.closest(".track").dataset.id;
  const pressed = b.getAttribute("aria-pressed") === "true";
  if (b.dataset.do === "mute") call("set_mute", { track, muted: !pressed });
  else call("set_effect_on", { track, effect_number: Number(b.dataset.n), on: !pressed });
};
$("tracks").oninput = (e) => {
  if (e.target.type === "range") e.target.nextElementSibling.textContent = db(e.target.value <= -60 ? null : Number(e.target.value));
};
$("tracks").onchange = (e) => {
  const track = e.target.closest(".track").dataset.id;
  if (e.target.type === "range") call("set_volume", { track, db: e.target.value <= -60 ? -70 : Number(e.target.value) });
  else if (e.target.value) call("add_effect", { track, effect: e.target.value });
};

async function ask(text) {
  if (!text || busy) return;
  $("message").value = "";
  $("ideas").innerHTML = "";
  say("user", text);
  const wait = say("assistant wait", "Working on it…");
  const done = await working(() => studio.chat(current.project.id, text, (line) => (wait.before(Object.assign(document.createElement("p"), { className: "edit", textContent: line })), ($("chat").scrollTop = $("chat").scrollHeight))));
  if (done instanceof Error) {
    say("user", text);
    say("assistant bad", done.message);
  }
}
$("ask").onsubmit = (e) => {
  e.preventDefault();
  ask($("message").value.trim());
};
$("ideas").onclick = (e) => e.target.matches("button") && ask(e.target.textContent);
$("undo").onclick = () => edit(() => studio.undo(current.project.id));
$("back").onclick = () => (location.hash = "");

$("download").onclick = async () => {
  const { project } = current;
  try {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(await studio.download(project));
    a.download = `${project.name}${project.versions.length > 1 ? " (nanofax)" : ""}.${EXTENSIONS[project.format]}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  } catch (e) {
    toast(e.message, 5000);
  }
};

/* ---------------------------------------------------------------- Which one is open: #<project id> */

async function route() {
  const id = location.hash.slice(1);
  // Sign-in comes back with its own things in the hash; only an id opens a project.
  if (!/^[0-9a-f-]{36}$/.test(id) || (cloud && !backend.user())) return showHome();
  try {
    const state = await studio.open(id);
    if (location.hash.slice(1) === id) show(state);
  } catch (e) {
    toast(e.message, 5000);
    history.replaceState(null, "", location.pathname);
    showHome();
  }
}
addEventListener("hashchange", route);
let who = backend.user()?.id;
backend.onAuth((u) => {
  if (u?.id === who) return; // a refreshed token, not a new person
  who = u?.id;
  if (cloud) route();
});
route();
