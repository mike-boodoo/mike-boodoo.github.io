/*
 * Accounts, engineer listings, mix requests and messages.
 *
 * Two implementations behind one interface:
 *  - Supabase (when assets/config.js names a project): Google sign-in through Supabase
 *    Auth, data in Postgres guarded by the row-level security in supabase/schema.sql.
 *  - Demo (no project configured): the same calls, kept in this browser's localStorage,
 *    with a few sample listings so the marketplace can be tried end to end.
 */
import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./config.js";

export const SERVICES = {
  mixing: "Mixing",
  mastering: "Mastering",
  mix_master: "Mix + master",
  stem_mastering: "Stem mastering",
  vocal_production: "Vocal production",
};
export const STATUSES = {
  pending: "Waiting for the engineer",
  accepted: "Accepted",
  in_progress: "In progress",
  delivered: "Delivered",
  completed: "Completed",
  declined: "Declined",
  cancelled: "Cancelled",
};

const ENGINEER_FIELDS = ["display_name", "headline", "bio", "location", "services", "genres", "daws", "price_mix", "price_master", "turnaround_days", "links", "published"];

function cleanEngineer(p) {
  const out = {};
  for (const k of ENGINEER_FIELDS) if (k in p) out[k] = p[k];
  return out;
}

function matches(e, { q = "", service = "" } = {}) {
  if (service && !(e.services || []).includes(service)) return false;
  if (!q) return true;
  const hay = [e.display_name, e.headline, e.bio, e.location, ...(e.genres || []), ...(e.daws || [])].join(" ").toLowerCase();
  return q.toLowerCase().split(/\s+/).every((w) => hay.includes(w));
}

/* ---------------------------------------------------------------- Supabase */

async function supabaseBackend() {
  const { createClient } = await import("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm");
  const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: true, detectSessionInUrl: true } });
  let user = null;
  const listeners = new Set();
  const toUser = (u) =>
    u && {
      id: u.id,
      email: u.email,
      name: u.user_metadata?.full_name || u.user_metadata?.name || u.email,
      avatar: u.user_metadata?.avatar_url || "",
    };
  const { data } = await sb.auth.getSession();
  user = toUser(data.session?.user);
  sb.auth.onAuthStateChange((_e, session) => {
    user = toUser(session?.user);
    listeners.forEach((f) => f(user));
  });
  const must = ({ data, error }) => {
    if (error) throw new Error(error.message);
    return data;
  };
  const needUser = () => {
    if (!user) throw new Error("Sign in first.");
    return user;
  };
  const withNames = async (rows) => {
    const ids = [...new Set(rows.flatMap((r) => [r.artist_id, r.engineer_id]))];
    if (!ids.length) return rows;
    const people = must(await sb.from("profiles").select("id, display_name").in("id", ids));
    const name = Object.fromEntries(people.map((p) => [p.id, p.display_name]));
    return rows.map((r) => ({ ...r, artist_name: name[r.artist_id] || "Artist", engineer_name: name[r.engineer_id] || "Engineer" }));
  };

  return {
    mode: "supabase",
    client: sb, // for /studio/, which keeps files and calls the `daw` function
    user: () => user,
    onAuth: (f) => (listeners.add(f), () => listeners.delete(f)),
    signIn: async () => {
      must(await sb.auth.signInWithOAuth({ provider: "google", options: { redirectTo: location.href } }));
    },
    signOut: async () => must(await sb.auth.signOut()),

    async listEngineers(filter) {
      const rows = must(await sb.from("engineers").select("*").eq("published", true).order("updated_at", { ascending: false }).limit(200));
      return rows.filter((e) => matches(e, filter));
    },
    async getEngineer(id) {
      return must(await sb.from("engineers").select("*").eq("id", id).maybeSingle());
    },
    async myEngineer() {
      const u = needUser();
      return must(await sb.from("engineers").select("*").eq("id", u.id).maybeSingle());
    },
    async saveEngineer(p) {
      const u = needUser();
      return must(await sb.from("engineers").upsert({ id: u.id, ...cleanEngineer(p) }).select().single());
    },

    async createRequest(r) {
      const u = needUser();
      if (r.engineer_id === u.id) throw new Error("That's your own listing.");
      return must(
        await sb
          .from("requests")
          .insert({ artist_id: u.id, engineer_id: r.engineer_id, song_title: r.song_title, service: r.service, notes: r.notes, reference_url: r.reference_url, budget: r.budget, session_code: r.session_code || null })
          .select()
          .single()
      );
    },
    async myRequests() {
      const u = needUser();
      const rows = must(await sb.from("requests").select("*").or(`artist_id.eq.${u.id},engineer_id.eq.${u.id}`).order("updated_at", { ascending: false }));
      const named = await withNames(rows);
      return { asArtist: named.filter((r) => r.artist_id === u.id), asEngineer: named.filter((r) => r.engineer_id === u.id) };
    },
    async updateRequest(id, patch) {
      needUser();
      const allowed = {};
      for (const k of ["status", "session_code", "delivery_url"]) if (k in patch) allowed[k] = patch[k];
      return must(await sb.from("requests").update(allowed).eq("id", id).select().single());
    },
    async messages(requestId) {
      const rows = must(await sb.from("messages").select("*").eq("request_id", requestId).order("created_at"));
      return rows;
    },
    async sendMessage(requestId, body) {
      const u = needUser();
      return must(await sb.from("messages").insert({ request_id: requestId, author_id: u.id, body }).select().single());
    },
  };
}

/* ---------------------------------------------------------------- Demo (this browser only) */

const SAMPLES = [
  {
    id: "sample-1",
    display_name: "Sample listing: Low End Studio",
    headline: "Punchy hip-hop and trap mixes with loud, clean masters",
    bio: "This is a sample listing that shows what an engineer's page looks like. It is not a real engineer. Connect Supabase (see README) for real listings.",
    location: "Atlanta, US",
    services: ["mixing", "mastering", "mix_master"],
    genres: ["Hip-hop", "Trap", "R&B"],
    daws: ["Pro Tools", "Ableton Live"],
    price_mix: 150,
    price_master: 50,
    turnaround_days: 5,
    links: [],
    published: true,
  },
  {
    id: "sample-2",
    display_name: "Sample listing: Glass House Mastering",
    headline: "Stem and stereo mastering for indie, pop and electronic",
    bio: "This is a sample listing that shows what an engineer's page looks like. It is not a real engineer.",
    location: "Berlin, DE",
    services: ["mastering", "stem_mastering"],
    genres: ["Indie", "Pop", "Electronic"],
    daws: ["Studio One", "Reaper"],
    price_mix: null,
    price_master: 70,
    turnaround_days: 3,
    links: [],
    published: true,
  },
  {
    id: "sample-3",
    display_name: "Sample listing: Room Tone",
    headline: "Live-band rock and metal mixes, vocal production",
    bio: "This is a sample listing that shows what an engineer's page looks like. It is not a real engineer.",
    location: "Manchester, UK",
    services: ["mixing", "vocal_production"],
    genres: ["Rock", "Metal", "Punk"],
    daws: ["Cubase", "Reaper"],
    price_mix: 220,
    price_master: null,
    turnaround_days: 7,
    links: [],
    published: true,
  },
];

function demoBackend() {
  const KEY = "nanofax-demo-v1";
  const load = () => {
    try {
      return JSON.parse(localStorage.getItem(KEY)) || {};
    } catch {
      return {};
    }
  };
  const db = Object.assign({ user: null, people: {}, names: {}, engineers: {}, requests: [], messages: [] }, load());
  const save = () => localStorage.setItem(KEY, JSON.stringify(db));
  const listeners = new Set();
  const uid = () => crypto.randomUUID();
  const now = () => new Date().toISOString();
  const needUser = () => {
    if (!db.user) throw new Error("Sign in first.");
    return db.user;
  };
  const all = () => [...SAMPLES, ...Object.values(db.engineers)];
  const nameOf = (id) =>
    all().find((e) => e.id === id)?.display_name || db.names[id] || "Artist";

  return {
    mode: "demo",
    user: () => db.user,
    onAuth: (f) => (listeners.add(f), () => listeners.delete(f)),
    async signIn() {
      const name = prompt("Demo mode: no Google project is connected yet, so this signs you in on this browser only.\n\nYour name:", db.user?.name || "");
      if (!name) return;
      // One person per name, so both sides of a request can be tried in one browser.
      const key = name.trim().toLowerCase();
      db.people[key] ||= uid();
      db.names[db.people[key]] = name.trim();
      db.user = { id: db.people[key], name: name.trim(), email: "", avatar: "" };
      save();
      listeners.forEach((f) => f(db.user));
    },
    async signOut() {
      db.user = null;
      save();
      listeners.forEach((f) => f(null));
    },

    async listEngineers(filter) {
      return all().filter((e) => e.published && matches(e, filter));
    },
    async getEngineer(id) {
      return all().find((e) => e.id === id) || null;
    },
    async myEngineer() {
      return db.engineers[needUser().id] || null;
    },
    async saveEngineer(p) {
      const u = needUser();
      db.engineers[u.id] = { ...(db.engineers[u.id] || {}), ...cleanEngineer(p), id: u.id, updated_at: now() };
      save();
      return db.engineers[u.id];
    },

    async createRequest(r) {
      const u = needUser();
      if (r.engineer_id === u.id) throw new Error("That's your own listing.");
      const row = { id: uid(), artist_id: u.id, status: "pending", created_at: now(), updated_at: now(), delivery_url: null, ...r };
      db.requests.unshift(row);
      save();
      return row;
    },
    async myRequests() {
      const u = needUser();
      const named = db.requests.map((r) => ({ ...r, artist_name: nameOf(r.artist_id), engineer_name: nameOf(r.engineer_id) }));
      return { asArtist: named.filter((r) => r.artist_id === u.id), asEngineer: named.filter((r) => r.engineer_id === u.id) };
    },
    async updateRequest(id, patch) {
      needUser();
      const r = db.requests.find((x) => x.id === id);
      if (!r) throw new Error("No such request.");
      for (const k of ["status", "session_code", "delivery_url"]) if (k in patch) r[k] = patch[k];
      r.updated_at = now();
      save();
      return r;
    },
    async messages(requestId) {
      return db.messages.filter((m) => m.request_id === requestId);
    },
    async sendMessage(requestId, body) {
      const u = needUser();
      const m = { id: uid(), request_id: requestId, author_id: u.id, body, created_at: now() };
      db.messages.push(m);
      save();
      return m;
    },
  };
}

export const backend = SUPABASE_URL && SUPABASE_ANON_KEY ? await supabaseBackend() : demoBackend();
