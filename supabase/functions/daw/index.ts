// The cloud side of /studio/: the DAW API and the agent, on projects kept in Supabase.
// Everything runs as the signed-in person, so row-level security (supabase/daw.sql) decides
// what it can reach. Set up and deploy: README.md, "The DAW agent".
import Anthropic from "npm:@anthropic-ai/sdk@1.25.0";
import { betaTool } from "npm:@anthropic-ai/sdk@1.25.0/helpers/beta/json-schema";
import { createClient } from "npm:@supabase/supabase-js@2";
import { runAgent } from "../_shared/agent.js";
import { DawError, EXTENSIONS } from "../_shared/daw.js";
import { makeHandler } from "../_shared/handler.js";

const BUCKET = "daw-projects";
const COLUMNS = "id, name, format, rev, versions, chat, updated_at";
const key = Deno.env.get("ANTHROPIC_API_KEY");
const anthropic = key ? new Anthropic({ apiKey: key }) : null;

// deno-lint-ignore no-explicit-any
function makeStore(sb: any, userId: string) {
  const files = sb.storage.from(BUCKET);
  return {
    async get(id: string) {
      const { data, error } = await sb.from("daw_projects").select(COLUMNS).eq("id", id).maybeSingle();
      if (error) throw error;
      if (!data) throw new DawError("That project isn't there any more.");
      return data;
    },
    async read(path: string) {
      const { data, error } = await files.download(path);
      if (error) throw error;
      return new Uint8Array(await data.arrayBuffer());
    },
    async create(row: { name: string; format: string; versions: unknown[] }) {
      const { data, error } = await sb.from("daw_projects").insert(row).select(COLUMNS).single();
      if (error) throw error;
      return data;
    },
    async discard(path: string) {
      await files.remove([path]);
    },
    // deno-lint-ignore no-explicit-any
    async save(row: any, { bytes, patch }: any) {
      let path: string | null = null;
      if (bytes) {
        path = `${userId}/${crypto.randomUUID()}.${EXTENSIONS[row.format as keyof typeof EXTENSIONS]}`;
        const { error } = await files.upload(path, bytes, { contentType: "application/octet-stream" });
        if (error) throw error;
        patch.versions.at(-1).path = path;
      }
      const { data, error } = await sb.from("daw_projects").update({ ...patch, rev: row.rev + 1 }).eq("id", row.id).eq("rev", row.rev).select(COLUMNS).maybeSingle();
      if (error || !data) {
        if (path) await files.remove([path]);
        if (error) throw error;
        throw new DawError("This project was changed somewhere else at the same time, so this change wasn't saved. Try again.");
      }
      // Files no version uses any more: undone, or older than the ones kept.
      const used = new Set(data.versions.map((v: { path: string }) => v.path));
      const gone = row.versions.map((v: { path: string }) => v.path).filter((p: string) => !used.has(p));
      if (gone.length) await files.remove(gone);
      return data;
    },
  };
}

Deno.serve(
  makeHandler({
    async signIn(req: Request) {
      const auth = req.headers.get("Authorization") || "";
      const token = auth.replace(/^Bearer /i, "");
      if (!token) return null;
      const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
        global: { headers: { Authorization: `Bearer ${token}` } },
        auth: { persistSession: false },
      });
      const { data } = await sb.auth.getUser(token);
      if (!data?.user) return null;
      return {
        store: makeStore(sb, data.user.id),
        async takeTurn() {
          const { data: left, error } = await sb.rpc("daw_take_turn");
          if (error) throw error;
          if (!left) throw new DawError("The agent has reached today's limit. The controls on each track still work, and it's back tomorrow.");
        },
      };
    },
    agent: anthropic ? (turn: object) => runAgent({ client: anthropic, betaTool, ...turn } as Parameters<typeof runAgent>[0]) : null,
    // deno-lint-ignore no-explicit-any
    keepAlive: (p: Promise<unknown>) => (globalThis as any).EdgeRuntime?.waitUntil(p),
  })
);
