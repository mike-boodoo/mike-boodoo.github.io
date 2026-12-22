/* Demo mode's projects: the cloud's own code, run here on files kept in this browser's
   IndexedDB. Same interface as api.js. Only a browser needs this one. */
import { DawError } from "../supabase/functions/daw/core/daw.js";
import * as projects from "../supabase/functions/daw/core/projects.js";
import { parseCommand } from "./basic.js";

export function createLocalStudio() {
  const db = new Promise((resolve, reject) => {
    const req = indexedDB.open("nanofax-studio", 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore("projects", { keyPath: "id" });
      req.result.createObjectStore("files");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(new Error("This browser won't let the site keep files. Private browsing can cause that."));
  });
  db.catch(() => {}); // reported by whichever call needs it
  const tx = async (mode, work) => {
    const t = (await db).transaction(["projects", "files"], mode);
    const req = work(t.objectStore("projects"), t.objectStore("files"));
    return new Promise((resolve, reject) => {
      t.oncomplete = () => resolve(req?.result);
      t.onerror = t.onabort = () => reject(new Error("This browser couldn't save that. It may be out of space."));
    });
  };
  const store = {
    async get(id) {
      return (await tx("readonly", (p) => p.get(id))) || Promise.reject(new DawError("That project isn't there any more."));
    },
    read: (path) => tx("readonly", (_, f) => f.get(path)),
    async create(row) {
      const full = { ...row, id: crypto.randomUUID(), rev: 0, chat: [], updated_at: new Date().toISOString() };
      await tx("readwrite", (p) => p.put(full));
      return full;
    },
    discard: (path) => tx("readwrite", (_, f) => f.delete(path)),
    async save(row, { bytes, patch }) {
      const next = { ...row, ...patch, rev: row.rev + 1, updated_at: new Date().toISOString() };
      if (bytes) next.versions.at(-1).path = crypto.randomUUID();
      const used = new Set(next.versions.map((v) => v.path));
      await tx("readwrite", (p, f) => {
        if (bytes) f.put(bytes, next.versions.at(-1).path);
        for (const v of row.versions) if (!used.has(v.path)) f.delete(v.path);
        p.put(next);
      });
      return next;
    },
  };
  return {
    mode: "demo",
    list: async () => (await tx("readonly", (p) => p.getAll())).sort((a, b) => b.updated_at.localeCompare(a.updated_at)),
    async upload(name, bytes) {
      const path = crypto.randomUUID();
      await tx("readwrite", (_, f) => f.put(bytes, path));
      return (await projects.create(store, { name, path })).project.id;
    },
    open: (id) => projects.open(store, id),
    call: (id, tool, input) => projects.call(store, id, tool, input),
    undo: (id) => projects.undo(store, id),
    async chat(id, message, onEdit) {
      const { summary } = await projects.open(store, id);
      const [tool, input] = parseCommand(message, summary);
      const { result } = await projects.call(store, id, tool, input);
      onEdit(result);
      return projects.chat(store, id, message, async () => ({ reply: result, notes: [] }));
    },
    download: async (project) => new Blob([await store.read(project.versions.at(-1).path)]),
    async remove(id) {
      const row = await store.get(id);
      await tx("readwrite", (p, f) => {
        for (const v of row.versions) f.delete(v.path);
        p.delete(id);
      });
    },
  };
}
