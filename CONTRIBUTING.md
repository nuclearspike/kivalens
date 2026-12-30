# Contribute to KivaLens

Start with the [local development instructions](README.md#local-development) and the [repository rules](AGENTS.md).
Use a separate Git worktree if you share a checkout. Stage files by name and check `git status` before each commit.

## Test a change

Leave `OPENAI_API_KEY` unset for routine tests. Never copy or commit `.env.local`.

> [!WARNING]
> Get the owner’s approval before any paid request. This includes `npm run eval:ai`.
> State the number of requests and the estimated cost first.

1. Describe the task a lender wants to complete and the result they expect.
2. For a bug fix, add a regression test. Verify that it fails before the fix and passes after the fix.
3. Run the relevant tests with `npm test`. Use `npm run test:watch` for repeated local tests.
4. Run `npm run i18n:check` after changes to text. Keep all nine [language files](src/i18n/locales) in sync.
5. Run `npm run lint`. Lower the [lint baseline](scripts/lint-baseline.json) when you fix existing problems. Never raise it to pass the gate.

### Kiva and Google data

Kiva can label JSON as `text/html` or return an error object with HTTP status 200.
Use the [recorded responses](src/test/fixtures/upstream) through `recorded()` or `recordedResponse()` in [src/test/upstream.ts](src/test/upstream.ts).

If an upstream response changes, run `node scripts/record-upstream-fixtures.mjs`.
Explain the change in the commit.

If you change how the app checks status, type, size, or content, verify a successful live response.
Run [the production server locally](README.md#local-development). After the catalog loads, run the check in a second terminal.

```sh
node scripts/smoke-live.mjs --url http://localhost:3000
```

Use a real browser for requests that the page sends directly to Kiva.
An error or a missing response blocks verification.

### Pull requests

Install Google Chrome for the browser tests. Run the full gate on the latest commit of the pull request.

```sh
node scripts/gate.mjs HEAD
```

The [gate](scripts/gate.mjs) checks the npm version and builds a clean copy of that commit with `npm ci`.
It runs Vitest, the language check, the RUM Worker type check, lint, and `npm audit`.
The gate sets `KL_TEST_BUILD=1` for the [browser tests](src/test). They use headless Chrome, the production build, and recorded data.

Include the result and the steps to verify the change in your pull request.
Merge only after the gate passes on the exact commit. Run the gate again if the commit changes.

## Releases

Only the owner can authorize a deployment. A pull request or a successful gate does not grant that approval.

### Update What’s New

1. Put the release date at the top of [src/releaseNotes.json](src/releaseNotes.json). Use `YYYY-MM-DD` in `America/Denver`.
2. If the date already exists, append items to that date.
3. Give each new item a unique `news_` key. Add a short sentence to each of the nine [language files](src/i18n/locales).
4. Describe what a lender can do or what changed. For maintenance, give a brief description. Omit internal identifiers and private details.
5. Keep earlier entries. The site hides entries older than six calendar months. You can remove expired entries and their translations together.
6. Run `npm run i18n:check` and include the notes in the release commit.

### Deploy from the main checkout

Merge the release into local `master` in the main checkout. Both `origin/master` and `heroku/master` must allow a fast-forward.
Use the same commit for the dry run and the deployment.

```sh
commit=$(git rev-parse HEAD)
node scripts/deploy.mjs "$commit" --dry-run
```

The [deploy script](scripts/deploy.mjs) checks the remotes, **What’s New**, the release gate, and the live site before either push.
Both commands compare the notes with Heroku’s branch. A repeat check of the same commit needs no extra note.
To reuse a full gate that passed for this commit, append `--gate <path-to-summary.json>` to either command.

After the dry run passes and the owner approves this release, run the next command in the same terminal.

```sh
node scripts/deploy.mjs "$commit" --yes
```

The script pushes to both remotes, verifies the live build against the gate, repeats the live checks, and reads the server log.
If it prints `DEPLOY FAILED`, report the failure and the exact rollback command immediately. Wait for the owner’s decision.
The script does not roll back automatically.

Use `node scripts/smoke-live.mjs` for an independent check of production at any time.
The gate, live checks, and fixture recorder make no paid calls.
Keep records in `analysis/gates/` and `analysis/deploys/` in the main checkout. Git ignores both directories.
