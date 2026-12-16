# Nanofax

Landing page for Nanofax, multiplayer audio bus routing. Static (index.html, styles.css, app.js) — no build step.

## Studio (`studio.html`)

A virtual DAW in the browser with two tracks:

- **Vocal** (audio): connect a microphone, arm, record. Recorded sample-accurately with an AudioWorklet, with latency compensation.
- **Keys** (MIDI): play the on-screen keyboard, the computer keyboard (A W S E D F T G Y H U J K, Z/X octave) or a MIDI keyboard (Web MIDI) into a built-in synth; arm to record notes.

The vocal's **Auto-tune** insert runs in the cloud DAW (farwire's `studio` service, `https://farwire-studio.onrender.com`): the take is uploaded as a WAV and comes back pitch-corrected to a key and scale, or to the Keys track's notes, with optional reverb. The page then plays the tuned take (A/B against the original) and draws the sung and corrected pitch.

Downloads: the mix (WAV, rendered in an OfflineAudioContext), the vocal alone (WAV) and the Keys track (.mid).

To use another cloud DAW (for example one running locally with `cargo run --release -p farwire --bin studio`), open `studio.html?studio=http://127.0.0.1:7470`, or set it under "Cloud DAW address". Microphone access needs https or localhost.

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
