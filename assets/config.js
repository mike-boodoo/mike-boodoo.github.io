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
 *
 * CLERK_PUBLISHABLE_KEY: the Clerk instance people sign in to on /my-sessions/, to see
 * their farwire's past sessions (pk_live_... or pk_test_...). Public by design. Empty: that
 * page says signing in isn't set up. The relay needs the same key (FARWIRE_CLERK_PUBLISHABLE_KEY).
 */
export const SUPABASE_URL = "https://cvcsnsbioohzktyczkcb.supabase.co";
export const SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImN2Y3Nuc2Jpb29oemt0eWN6a2NiIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTM2MzUzNTMsImV4cCI6MjEwOTIxMTM1M30.LpSZju4h6O07PhD0L8z4Im0MXkmRmclHT_z-6DW5oLo";
export const RELAY = "wss://farwire-relay.onrender.com";
export const CLERK_PUBLISHABLE_KEY = "";
