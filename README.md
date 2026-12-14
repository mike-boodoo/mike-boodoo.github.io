# Nanofax

Landing page for Nanofax, multiplayer audio bus routing. Static (index.html, styles.css, app.js) — no build step.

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

## Monitoring

`.github/workflows/monitor.yml` checks the live site every 15 minutes, after every Pages deploy, and on demand (Actions → Site monitor → Run workflow). It runs `.github/scripts/check-site.sh`, which loads the home page, `styles.css` and `app.js`, confirms each returns 200 with the expected content, and flags pages slower than 3 seconds. A check is retried three times before it counts as failed.

- When a check fails, the workflow opens one issue labelled `site-down`, and GitHub emails you about it.
- When the site recovers, the workflow comments on the issue and closes it.
- Each run's results table is in the run's summary page.

To check by hand: `.github/scripts/check-site.sh https://mike-boodoo.github.io`.

GitHub can delay scheduled runs at busy times, and it pauses schedules in repositories with no activity for 60 days; re-enable the workflow from the Actions tab if that happens.
