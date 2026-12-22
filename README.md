# Nanofax

The Nanofax website. Static files, no build step.

| Path | What it is |
|---|---|
| `index.html`, `styles.css`, `app.js` | The landing page, with an Engineers section and links to the engineers and the web mixer. |
| `sessions/` | **Public sessions**: the sessions their hosts made public, read live from the relay's `GET /sessions`, with search. Ask to join in the web mixer, or copy the code for the plugin. |
| `engineers/` | **Find an engineer**: the marketplace of mixing and mastering engineers, with search and filters, and each engineer's page with a request form. |
| `dashboard/` | Requests an artist has sent, requests sent to an engineer (accept, decline, start, deliver, complete), messages on each request, and the engineer's own listing. |
| `mixer/` | **The web mixer**: joins a farwire session with an invite link or a short code, the same ones the plugin shows, or starts one and lets people in. |
| `studio/` | **The DAW agent**: upload an Ableton Live or REAPER project, then change it from any device by telling an agent what to do. See [The DAW agent](#the-daw-agent). |
| `zample/` | **Zample**: a standalone sample library demo, separate from Nanofax. Browser-synthesised loops with matched previews, a loop stack and WAV export. One file, no backend; credits are demo only. |
| `assets/` | Shared styles, the top bar with Google sign-in (`shell.js`), the accounts and data layer (`backend.js`), and `config.js`. |
| `supabase/schema.sql` | The database: tables and the row-level security that decides who can read and change what. |
| `supabase/daw.sql`, `supabase/functions/` | The DAW agent's database rules and its cloud function. |
| `tests/` | Tests for the DAW agent: `node --test "tests/*.test.js"` (Node 22, nothing to install). |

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

## The DAW agent

`/studio/`: upload a project on your computer, open the same page on your phone, and say
"add reverb to the vocals". The agent (Claude) calls DAW functions that change the project
file in the cloud. Download it into the original project folder and open it in your DAW.
Every change is a version, so the upload is always kept and Undo steps back.

| | Ableton Live `.als` | REAPER `.rpp` |
|---|---|---|
| Tempo, volume, pan, mute, rename, sends | Yes | Yes |
| Add reverb, delay, EQ, compressor | Copied from one already in the set (also saturator, chorus, limiter) | Yes: REAPER's own plugins, at their default settings |
| Change an effect's settings | Most of a Live device's settings | Dry/wet mix only |
| Turn effects on and off, remove them | Yes | Yes |

Live's devices differ between Live versions, and Live won't open a set with a wrong one, so
a new device is always a copy of one that set already has. Live's default set has a reverb
and a delay on its return tracks. Other DAWs aren't supported: Logic, FL Studio and Pro
Tools projects are closed formats. The site can't play a project.

With `assets/config.js` empty the page runs in demo mode: projects stay in that browser and
only simple typed commands work, with no language model.

### Turning it on

After steps 1 to 6 of [Accounts and the marketplace](#accounts-and-the-marketplace):

1. In Supabase's **SQL editor**, run `supabase/daw.sql`.
2. Make an API key at platform.claude.com and set a monthly spend limit on it there. Each
   message to the agent costs you money. `daw.sql` allows 30 a day per account and 500 a
   day for the whole site; the two numbers are in `daw_take_turn`.
3. With the [Supabase CLI](https://supabase.com/docs/guides/cli), from this folder:

   ```bash
   supabase login
   supabase link --project-ref <your project ref>
   supabase secrets set ANTHROPIC_API_KEY=<the key>
   supabase functions deploy daw
   ```

The key stays in Supabase and never reaches the browser. The model used needs 30-day data
retention on the Anthropic account.

### How it's split, and moving it into an app

| File | What it is | In an app |
|---|---|---|
| `supabase/functions/daw/core/daw.js` | The DAW API: reads and edits project files. | Stays in the cloud |
| `supabase/functions/daw/core/agent.js`, `projects.js`, `handler.js` | The agent, versions and undo, and the HTTP side. | Stays in the cloud |
| `studio/api.js` | The client: list, upload, open, call, chat, undo, download, delete. No page code, no imports. | Take it as it is |
| `studio/studio.js`, `index.html`, `studio.css` | The page. | Rebuild with native screens, or show in a web view |
| `studio/local.js`, `basic.js` | Demo mode. | Leave out |

A JavaScript app (React Native, Capacitor, Electron) signs in with its own supabase-js
client and calls `createCloudStudio({ supabase, url, anonKey })`. An app in another language
makes the calls in [docs/studio-api.md](docs/studio-api.md). A native app also needs its own
redirect URL added under Supabase's **URL Configuration**.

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
