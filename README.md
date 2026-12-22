# Nanofax

The Nanofax website. Static files, no build step.

| Path | What it is |
|---|---|
| `index.html`, `styles.css`, `app.js` | The landing page, with an Engineers section and links to the engineers and the web mixer. |
| `sessions/` | **Public sessions**: the sessions their hosts made public, read live from the relay's `GET /sessions`, with search. Ask to join in the web mixer, or copy the code for the plugin. |
| `engineers/` | **Find an engineer**: the marketplace of mixing and mastering engineers, with search and filters, and each engineer's page with a request form. |
| `dashboard/` | Requests an artist has sent, requests sent to an engineer (accept, decline, start, deliver, complete), messages on each request, and the engineer's own listing. |
| `mixer/` | **The web mixer**: joins a farwire session with an invite link or a short code, the same ones the plugin shows, or starts one and lets people in. |
| `offcut/` | **Offcut**: a standalone sample library demo, separate from Nanofax. Browser-synthesised loops with matched previews, a loop stack and WAV export. One file, no backend; credits are demo only. |
| `assets/` | Shared styles, the top bar with Google sign-in (`shell.js`), the accounts and data layer (`backend.js`), and `config.js`. |
| `supabase/schema.sql` | The database: tables and the row-level security that decides who can read and change what. |

## The web mixer

`mixer/` runs farwire's own session code in the browser: `mixer/pkg/` is the WebAssembly
build of `web/` in [farwire-macos](https://github.com/mike-boodoo/farwire-macos), which
compiles core's replica, CRDT, rooms and audio code unchanged. It talks to the relay over a
WebSocket, the same `wss://` endpoint the plugin uses, so to the relay and to everyone in
the session the browser is one more DAW.

- **Join**: paste an invite link (in straight away) or a code like `482-913-0571` (the
  host presses Let in in their farwire window). `/mixer/#join=<code or link>` fills it in;
  the dashboard's "Open in web mixer" uses that.
- **Start a session**: the browser hosts, claims a code on the relay, and lets people in.
  An artist pastes the code into the plugin's Join box.
- **Hear it**: every audio channel in the session, on a timeline at the song positions
  they were recorded at, and live while a take is being recorded (live audio plays
  without the shared effects until the take ends).
- **Mix**: fader, pan, mute and solo per channel and a master fader. These are yours
  alone, kept in this browser.
- **Shared with the session**: effects (gain, low-pass, high-pass) and each channel's
  print level are signed changes in the session. Everyone's DAW applies them.
- **Export**: the mix, or one channel as a stem, as a 24-bit 48 kHz WAV.
- **Public or private**: a session started here is private. Switch it to Public, with a
  title and tags, and it's listed on the relay while this tab stays connected: anyone
  can find it on Public sessions (or in the plugin) and ask to join; you let each person in.

A browser can only reach relays with a `wss://` (or `ws://`) address. farwire's public
relay is one; a session on `127.0.0.1` or a plain `host:7447` relay can't be joined from
the web until the host opens it to the internet ("Anyone (internet)" in the plugin).
MIDI channels show on the timeline but aren't played in the browser yet.

To rebuild `mixer/pkg/` after core changes, from farwire-macos: `web/build.sh <path to this repo>/mixer/pkg`.

## Accounts and the marketplace

With `assets/config.js` empty, the site runs in **demo mode**: sign-in asks for a name,
and listings, requests and messages are kept in this browser's storage only. Three
sample listings, labelled as samples, show what listings look like. A banner says so on
every page.

To go live with Google sign-in and shared data, connect a Supabase project (the free
plan is enough to start):

1. Create a project at supabase.com.
2. In its **SQL editor**, run `supabase/schema.sql`.
3. In Google Cloud console, **APIs & Services → Credentials → Create OAuth client ID**,
   type "Web application". Add the authorized redirect URI
   `https://<your project ref>.supabase.co/auth/v1/callback` (Supabase shows it on the
   Google provider page).
4. In Supabase, **Authentication → Sign In / Providers → Google**: turn it on and paste
   the client ID and secret.
5. **Authentication → URL Configuration**: Site URL `https://mike-boodoo.github.io`, and
   add `https://mike-boodoo.github.io/**` to the redirect URLs.
6. Put the project URL and its **anon public** key in `assets/config.js`. Both are meant
   to be public: what they can do is limited by the row-level security in the schema.

### farwire sign-in and plans

The farwire plugin signs in through `/link/` (email, Google or GitHub) and needs a plan
after a new account's free month. With the project above set up:

1. Run `supabase/schema.sql` again (it adds `plugin_links`, `subscriptions`, `devices`,
   `trials` and the two sign-in functions). `devices` and `trials` keep licensing strict:
   a license works on two computers at once, and each computer gets one free month,
   whichever account signs in on it. `revocations` and `claim_access` pause access remotely: farwire
   locks and sends its person to `/claim/`, where signing in restores it.
2. **Authentication → Sign In / Providers**: turn on **Email** (magic links) and
   **GitHub**. For GitHub, make an OAuth app at github.com/settings/developers with the
   callback `https://<your project ref>.supabase.co/auth/v1/callback`, and paste its
   client ID and secret.
3. The redirect URL `https://mike-boodoo.github.io/**` from step 5 covers `/link/`.
4. On farwire's relay (Render → Environment), set `FARWIRE_SUPABASE_URL` to the project
   URL and `FARWIRE_SUPABASE_SERVICE_KEY` to its **service_role** key (secret: only ever on
   the relay), next to the store settings in farwire's `deploy/README.md`.
5. In Lemon Squeezy, **Settings → Webhooks**: add
   `https://farwire-relay.onrender.com/webhooks/lemonsqueezy` with a signing secret, for
   the `subscription_*` events, and set the same secret on the relay as
   `FARWIRE_LS_WEBHOOK_SECRET`.
6. Also on the relay: `FARWIRE_LICENSE_SIGNING_KEY`, the key the plugin's license
   answers are signed with (secret: only ever on the relay). Without it the plugin still
   works, but it checks its license again each time a DAW opens it.

Not built yet: payments (e.g. Stripe Connect, so artists pay through the site and
engineers get paid out), reviews and ratings, file uploads for stems and deliveries
(deliveries are a link for now), and email notifications for new requests.

## GitHub Pages

This repository is ready to deploy as a GitHub Pages site.

1. Push this repository to GitHub.
2. In the repo settings, open Pages.
3. Choose Source: GitHub Actions.
4. The included workflow in `.github/workflows/deploy-pages.yml` will publish the site automatically.
5. Your site will be available at:

```text
https://<your-username>.github.io/<repository-name>/
```

The `.nojekyll` file is included so static assets are served without Jekyll processing.
