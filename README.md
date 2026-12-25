# KivaLens

[KivaLens](https://www.kivalens.org) — the advanced loan-search tool for
[Kiva.org](https://www.kiva.org) micro-lending — rebuilt on a modern stack with
**zero Bootstrap**.

The previous version — the 2015 app (React 0.14 + Reflux + Bootstrap 3 /
Bootswatch Flatly + Browserify) — is preserved on the
[`legacy`](../../tree/legacy) branch and the `v1-legacy` tag. This rebuild
reproduces its rendered look and behavior using:

| Layer            | 2015 app                       | This app                          |
| ---------------- | ------------------------------ | --------------------------------- |
| Build            | Browserify + Babel 5 + gulp    | Vite 8                            |
| Language         | ES2015 JSX                     | TypeScript 5.9                    |
| UI runtime       | React 0.14                     | React 19                          |
| State            | Reflux stores                  | zustand (+ immer)                 |
| Routing          | react-router 1                 | react-router-dom 7 (hash router)  |
| CSS framework    | Bootstrap 3 / Flatly + SCSS    | **None** — hand-rolled `src/ui/` + `src/styles/base/` |
| Charts           | Highcharts (vendor bundle)     | recharts                          |
| Selects          | react-select v1                | react-select v5 (restyled to v1)  |
| Sliders          | react-slider                   | rc-slider (restyled)              |
| Server           | Express proxy server           | Node server (`server/prod.mjs`) + Vite dev plugin |

## No Bootstrap, same pixels

- `src/ui/` — hand-written components exposing the subset of the
  react-bootstrap API the app uses (Grid, Button, Form, Card, ListGroup,
  Badge, Alert, Tabs, Modal, Dropdown, ProgressBar, OverlayTrigger/Popover,
  Navbar/Nav). No runtime dependencies.
- `src/styles/base/` — a hand-written CSS base layer that reproduces the
  Bootstrap 3 Flatly 3.3.5 rendering (buttons, forms, tabs, panels, alerts,
  modals, badges, progress bars, grid, utilities). Values were lifted from
  `reference/flatly-3.3.5-reference.css` (kept for reference only — never
  imported).
- `src/styles/main.scss` — the KivaLens green theme, ported from the 2015 app's
  `application.scss`.

## Run

```bash
npm install
npm run dev      # http://localhost:5173 (or --port)
```

On startup the dev plugin downloads all fundraising loans from Kiva's API and
serves them at the same `/api/` endpoints the production KivaLens server uses
(first page-load may briefly use the Kiva-direct path while data is prepared).

```bash
npm run build    # tsc + vite build
npm run lint
```

## Production

The same API the dev plugin provides is served in production by a tiny,
dependency-free Node server, so dev and prod share one implementation:

| File | Role |
| ---- | ---- |
| `server/klCore.mjs` | All the logic — Kiva download, KLS batch packaging, periodic refresh, and the `/api/*`, `/graphql`, `/proxy/*` request handlers. Node builtins only. |
| `server/klDevPlugin.ts` | Thin Vite plugin that mounts `klCore` into `vite dev`. |
| `server/prod.mjs` | Production HTTP server: serves the built `dist/` SPA + mounts `klCore`. Listens on `$PORT`. |

```bash
npm run build       # produces dist/
npm start           # node server/prod.mjs — serves dist/ + the API on $PORT
```

The server upgrades HTTP→HTTPS behind a TLS-terminating proxy
(`x-forwarded-proto`), sends an A+ set of security headers (CSP, HSTS,
nosniff, frame-deny, referrer + permissions policies), gzips the loan batches,
refreshes the dataset every 10 minutes, and proxies Kiva's `getGraphData` and
the A+ Google-Sheet through `/proxy/*` with the header recipe Kiva's WAF
requires (no browser `User-Agent`). It has **zero runtime dependencies** (Node
builtins only).

## Releasing

Rules for changes and releases are in [AGENTS.md](AGENTS.md).

The release gate uses installed Google Chrome in headless mode for the search test.
The test uses the built site and recorded loan data. It makes no external requests.

Before each deploy, update **About → What’s New** in the release commit.

1. Add the release date (YYYY-MM-DD in America/Denver) at the top of [src/releaseNotes.json](src/releaseNotes.json).
   For another release on the same day, add items under the existing date.
2. Give each new bullet a unique `news_` key. Write a short sentence in each of the nine
   [language files](src/i18n/locales). Say what a lender can do or which problem the release fixes.
   For maintenance, describe the work briefly. Omit internal identifiers and private details.
3. Keep earlier dates and their notes. The tab automatically omits dates older than six calendar months.
   You can remove expired groups and their translations together.

The language check validates the list and its translations. Both deploy commands compare the
candidate commit with Heroku's branch before either push, even with a saved gate result.
A repeat check of the same commit needs no extra note.

```bash
node scripts/gate.mjs <commit>               # build a clean copy and run every check
node scripts/deploy.mjs <commit> --dry-run   # everything but the pushes
node scripts/deploy.mjs <commit> --yes       # push, wait for the live build, check the live site
node scripts/smoke-live.mjs                  # check the live site's features at any time
node scripts/record-upstream-fixtures.mjs    # re-record Kiva's and Google's answers for the tests
```
