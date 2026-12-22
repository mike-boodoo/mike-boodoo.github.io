/*
 * The studio's client: everything an app needs to list, upload, edit and download projects.
 *
 * It has no page code and imports nothing, so a mobile or desktop app can take this file as
 * it is and pass in its own Supabase client (supabase-js, signed in however that app signs
 * people in). All the work on project files happens in the cloud. The HTTP calls underneath
 * are in docs/studio-api.md, for an app in another language.
 */
const COLUMNS = "id, name, format, updated_at";

export function createCloudStudio({ supabase, url, anonKey, fetch = globalThis.fetch.bind(globalThis) }) {
  const files = supabase.storage.from("daw-projects");
  const must = ({ data, error }) => {
    if (error) throw new Error(error.message);
    return data;
  };
  const signedIn = async () => must(await supabase.auth.getSession()).session || Promise.reject(new Error("Sign in first."));
  const post = async (body) => {
    const session = await signedIn();
    const res = await fetch(`${url}/functions/v1/daw`, {
      method: "POST",
      headers: { Authorization: `Bearer ${session.access_token}`, apikey: anonKey, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "The studio can't be reached right now.");
    return res;
  };
  const act = async (body) => (await post(body)).json();

  return {
    mode: "cloud",
    list: async () => must(await supabase.from("daw_projects").select(COLUMNS).order("updated_at", { ascending: false })),
    /* bytes: a Uint8Array, ArrayBuffer or Blob. Returns the new project's id. */
    async upload(name, bytes) {
      const { user } = await signedIn();
      const path = `${user.id}/${Date.now()}-${Math.random().toString(36).slice(2)}`;
      must(await files.upload(path, bytes, { contentType: "application/octet-stream" }));
      return (await act({ action: "create", name, path })).project.id;
    },
    open: (id) => act({ action: "open", id }),
    call: (id, tool, input) => act({ action: "call", id, tool, input }),
    undo: (id) => act({ action: "undo", id }),
    /* onEdit(text) is called for each change as the agent makes it. */
    async chat(id, message, onEdit = () => {}) {
      const res = await post({ action: "chat", id, message });
      const handle = (line) => {
        const event = JSON.parse(line);
        if (event.type === "edit") onEdit(event.text);
        if (event.type === "error") throw new Error(event.error);
        return event.type === "done" ? event : null;
      };
      let rest = "";
      const take = (text) => {
        const lines = (rest + text).split("\n");
        rest = lines.pop();
        for (const line of lines) {
          const done = handle(line);
          if (done) return done;
        }
        return null;
      };
      let done = null;
      // React Native's fetch has no streaming body: there, everything arrives at the end.
      if (!res.body?.getReader) done = take(await res.text());
      else {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        while (!done) {
          const part = await reader.read();
          if (part.done) break;
          done = take(decoder.decode(part.value, { stream: true }));
        }
      }
      if (!done) throw new Error("The connection dropped. The agent may still have finished: reopen the project to see.");
      return done;
    },
    /* A Blob of the project file as it is now. */
    download: async (project) => must(await files.download(project.versions.at(-1).path)),
    async remove(id) {
      const { versions } = must(await supabase.from("daw_projects").select("versions").eq("id", id).single());
      must(await supabase.from("daw_projects").delete().eq("id", id));
      must(await files.remove(versions.map((v) => v.path)));
    },
  };
}
