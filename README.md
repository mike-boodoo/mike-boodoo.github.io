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
