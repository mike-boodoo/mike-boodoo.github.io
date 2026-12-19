/*
 * Site configuration.
 *
 * SUPABASE_URL / SUPABASE_ANON_KEY: the Supabase project that holds accounts (Google
 * sign-in), engineer listings, mix requests and messages. Both are meant to be public:
 * the anon key can only do what the row-level security in supabase/schema.sql allows.
 * Leave them empty and the site runs in demo mode: everything is kept in this browser
 * only, with sample listings, so the pages can be tried without a backend.
 * Setup: see README.md, "Accounts and the marketplace".
 *
 * RELAY: where the web mixer meets DAWs. The same public relay the plugin uses.
 */
export const SUPABASE_URL = "";
export const SUPABASE_ANON_KEY = "";
export const RELAY = "wss://farwire-relay.onrender.com";
