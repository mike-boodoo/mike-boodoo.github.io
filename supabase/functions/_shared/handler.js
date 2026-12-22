/* The `daw` function's HTTP side, apart from index.ts so it can be tested without a deploy. */
import { DawError } from "./daw.js";
import * as projects from "./projects.js";

const CORS = {
  "Access-Control-Allow-Origin": "*", // requests carry a bearer token, never cookies
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const explain = (e) => {
  if (e instanceof DawError) return e.message;
  console.error(e);
  return "Something went wrong on our side. Nothing was changed.";
};

/*
 * signIn(req) -> a session for the signed-in person, or null:
 *   { store, takeTurn() }   takeTurn throws a DawError when they're out of turns today
 * agent -> one agent turn (see agent.js), or null when no API key is set
 * keepAlive(promise) -> lets a turn finish and save after the phone has gone away
 */
export function makeHandler({ signIn, agent, keepAlive = () => {} }) {
  return async (req) => {
    if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
    if (req.method !== "POST") return json(405, { error: "Use POST." });
    try {
      const session = await signIn(req);
      if (!session) return json(401, { error: "Sign in first." });
      const body = await req.json().catch(() => null);
      const { store } = session;
      if (body?.action === "create" && typeof body.path === "string") return json(200, await projects.create(store, body));
      if (!body || !UUID.test(body.id)) return json(400, { error: "Which project?" });

      if (body.action === "open") return json(200, await projects.open(store, body.id));
      if (body.action === "call") return json(200, await projects.call(store, body.id, body.tool, body.input));
      if (body.action === "undo") return json(200, await projects.undo(store, body.id));
      if (body.action !== "chat") return json(400, { error: "Unknown action." });

      const message = typeof body.message === "string" ? body.message.trim() : "";
      if (!message || message.length > 2000) return json(400, { error: "Write a message of up to 2,000 characters." });
      if (!agent) return json(503, { error: "The agent isn't set up yet: the site's owner needs to add an API key." });
      await session.takeTurn();

      // One JSON object a line: each edit as it's made, then the result.
      const { readable, writable } = new TransformStream();
      const writer = writable.getWriter();
      const encoder = new TextEncoder();
      const emit = (event) => void writer.write(encoder.encode(JSON.stringify(event) + "\n")).catch(() => {});
      const turn = projects
        .chat(store, body.id, message, (turn) => agent({ ...turn, emit }))
        .then((done) => emit({ type: "done", ...done }), (e) => emit({ type: "error", error: explain(e) }))
        .finally(() => writer.close().catch(() => {}));
      keepAlive(turn);
      return new Response(readable, { headers: { ...CORS, "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" } });
    } catch (e) {
      return json(e instanceof DawError ? 400 : 500, { error: explain(e) });
    }
  };
}
