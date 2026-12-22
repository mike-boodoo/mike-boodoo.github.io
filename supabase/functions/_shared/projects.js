/*
 * What can be done to a stored project: open it, call a DAW function, undo, or ask the agent.
 * Every change is a new version, so the uploaded file is always kept and undo is a step back.
 *
 * `store` is where projects live (Supabase in the cloud, this browser in demo mode):
 *   get(id) -> row, read(path) -> bytes,
 *   save(row, { bytes, patch }) -> row   writes a new file if bytes are given, and only if
 *                                        nobody else changed the row since it was read
 *   create({ name, format, versions }) -> row,   discard(path)
 * A row: { id, name, format, rev, versions: [{ path, note, at }], chat: [{ role, text }] }
 */
import { DawError, openProject, run } from "./daw.js";

const KEEP_VERSIONS = 20; // and the original
const KEEP_CHAT = 30;

async function load(store, id) {
  const row = await store.get(id);
  return { row, doc: await openProject(await store.read(row.versions.at(-1).path)) };
}
const view = (row, doc) => ({ project: row, summary: doc.summary() });

/* The list of versions with one more on it; store.save fills in the new one's path. */
function withVersion(row, note) {
  const kept = [...row.versions, { path: null, note: note.slice(0, 1000), at: new Date().toISOString() }];
  return kept.length > KEEP_VERSIONS + 1 ? [kept[0], ...kept.slice(-KEEP_VERSIONS)] : kept;
}

/* Make a project of a file already uploaded to `path`. A file that can't be edited is deleted. */
export async function create(store, { name, path }) {
  if (typeof name !== "string" || !name.trim() || name.length > 200) throw new DawError("The project needs a name of up to 200 characters.");
  let doc;
  try {
    doc = await openProject(await store.read(path));
    doc.summary();
  } catch (e) {
    await store.discard(path);
    throw e;
  }
  return view(await store.create({ name: name.trim(), format: doc.format, versions: [{ path, note: "Uploaded", at: new Date().toISOString() }] }), doc);
}

export async function open(store, id) {
  const { row, doc } = await load(store, id);
  return view(row, doc);
}

export async function call(store, id, tool, input) {
  const { row, doc } = await load(store, id);
  const { result, changed } = run(doc, tool, input);
  if (!changed) return { ...view(row, doc), result };
  const saved = await store.save(row, { bytes: await doc.bytes(), patch: { versions: withVersion(row, result) } });
  return { ...view(saved, doc), result };
}

export async function undo(store, id) {
  const row = await store.get(id);
  if (row.versions.length < 2) return open(store, id);
  const doc = await openProject(await store.read(row.versions.at(-2).path));
  return view(await store.save(row, { patch: { versions: row.versions.slice(0, -1) } }), doc);
}

/* `agent({ doc, name, chat, message })` does the turn; nothing is saved unless it finishes. */
export async function chat(store, id, message, agent) {
  const { row, doc } = await load(store, id);
  const { reply, notes } = await agent({ doc, name: row.name, chat: row.chat, message });
  const patch = { chat: [...row.chat, { role: "user", text: message }, { role: "assistant", text: reply }].slice(-KEEP_CHAT) };
  if (notes.length) patch.versions = withVersion(row, notes.join(" "));
  const saved = await store.save(row, { bytes: notes.length ? await doc.bytes() : null, patch });
  return { ...view(saved, doc), reply };
}
