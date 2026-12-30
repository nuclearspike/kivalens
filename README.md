# KivaLens

**[Search Kiva loans](https://www.kivalens.org/search)** · [Quick start](#your-first-search) · [What’s New](https://www.kivalens.org/about/whats-new) · [Local development](#local-development) · [Contribute](CONTRIBUTING.md)

KivaLens is a free, independent website for people who lend on [Kiva](https://www.kiva.org/).
Find loans by purpose, location, field partner, or repayment date.
You can compare loans, read each borrower’s story, and prepare a basket before you visit Kiva.
Kiva handles checkout and payments.

![The Expiring Soon search shows filters, loan cards, and a selected loan’s monthly repayment chart side by side.](docs/screenshots/search.png)

*Expiring Soon shows loans close to their deadline. Select a loan to see how much the borrower expects to repay each month.*

## Your first search

You can search without a Kiva account or lender ID. On your first visit, KivaLens shows the
**Simple** layout. Each ready-made search shows its current loan count.

<details>
<summary>See the welcome screen and ready-made searches</summary>

![The welcome screen shows the Simple filters and the Open buttons beside ready-made searches such as Expiring Soon and Pays Back Fast.](docs/screenshots/welcome.png)

</details>

1. Open [Search](https://www.kivalens.org/search).
2. Select **Open** beside **Expiring Soon**.
3. Select a loan card to read the borrower’s story.
4. Choose **Detailed** on the **Details** tab to see the repayment schedule.
5. Select **Lend** to add the loan to your KivaLens basket.
6. In your [Basket](https://www.kivalens.org/basket), select **Checkout at Kiva**.

Kiva opens in a new tab. Check loan availability, amounts, and any suggested donation before you confirm.
If KivaLens asks you to check a previous checkout, select **See what went through**.

To start your own search, choose a filter such as **Region** or **Sectors**.
If a search has no results, remove a filter or select **Reset**.

## What you can do

| Goal | Where to start |
| --- | --- |
| Compare repayment dates | Set a maximum under **Repaid In (months)**. Sort by the date when borrowers expect to repay 50%, 75%, or 100% of the loan. |
| Compare loans side by side | Enable **Compare loans in search results** in [Options → Advanced](https://www.kivalens.org/options#kl-compare-loans). Select at least two loans. Your basket stays the same. |
| Review a group of loans | Use **Bulk Add** to add several loans. In **Basket**, select a chart bar to see the loans in that group. |
| Research field partners | Use [Partners](https://www.kivalens.org/partners) to compare risk ratings, late payments, and defaults. Open a partner’s loans from the same page. |
| Balance your portfolio | Set your public **Kiva Lender ID** in [Options](https://www.kivalens.org/options). Use **Your Portfolio** to limit loans by country, sector, activity, or partner. |
| Repeat or share a search | Use **History** for recent searches. Save a search from **Saved Searches**. Use [Saved](https://www.kivalens.org/saved) to rename, share, export, or import searches. |
| Follow new matches | Enable **Show the RSS tab in Search** in [Options → Advanced](https://www.kivalens.org/options#kl-show-rss-tab). Copy the feed link from **RSS** into your feed reader. |
| Explore trends | [Stats](https://www.kivalens.org/stats) shows loan totals. [Teams](https://www.kivalens.org/teams) compares your teams’ membership and loan activity. |
| Search in your own words | In **Ask KivaLens**, try “Show me education loans in Peru that borrowers can repay within a year.” |

## Customize your view

Open **More criteria** to see the other filters. Select **Customize** to choose the default filters and their order.
Point to a topic or use **Tab** to see which boxes the topic will check or clear.
Press **Escape** to close the preview.
**Save layout** keeps your choices in this browser. Active criteria stay visible.

![In dark mode, the Repayment & risk preview lists seven boxes to check and one that already has a check mark.](docs/screenshots/customize.png)

Result cards, loan details, and partner details each have **Basic**, **Detailed**, and **Custom** layouts.
For example, you can keep the cards short and show the full repayment chart in the loan details.

### Languages and accessibility

- Use the globe menu to select English, Español, Français, Deutsch, Italiano, Nederlands, Português (Brasil), 日本語, or 简体中文.
- Under **Appearance** in [Options](https://www.kivalens.org/options), choose **Light**, **Dark**, or **Match my device**.
- Use **Filter text size** under **Search layout** to enlarge the filter labels.
- In **Customize**, use **Tab** to reach a six-dot handle. Press **↑** or **↓** to move the criterion.

### Privacy and data sources

Kiva supplies the public loan data and photos. The A+ Team provides additional [partner research](https://www.kivalens.org/about/advanced).
The screenshots show KivaLens on December 30, 2026. Loan counts and availability change throughout the day.

- Your browser stores your searches, basket, preferences, and optional lender ID. If you clear site data, you lose these local choices.
- With a lender ID, KivaLens can read your public Kiva history and exclude loans you already funded.
- **Ask KivaLens** sends messages and relevant context to OpenAI through the KivaLens server. This context can include your filters, basket, and lender ID. KivaLens logs conversations. Keep sensitive information out of chat.
- You can disable usage statistics in [Options → Privacy](https://www.kivalens.org/options#privacy). The [privacy policy](https://www.kivalens.org/privacy) explains diagnostics and data retention.

For help with KivaLens, use **Send Feedback** on the site. Read replies in **My Reports**.
For account or payment questions, visit the [Kiva Help Center](https://www.kiva.org/help).

## Local development

Use **Node.js 22.x** and **npm 11.x**, as specified in [package.json](package.json).
A basic search needs internet access to Kiva. It works without API keys or Redis.

> [!WARNING]
> Leave `OPENAI_API_KEY` unset for ordinary development.
> With a key, a catalog refresh can make paid requests to resolve ambiguous borrower ages, even if chat is off.

```sh
git clone https://github.com/nuclearspike/kivalens.git
cd kivalens
npm ci
npm run dev
```

Open [localhost:5555/search](http://localhost:5555/search) or use the URL that Vite prints.
On a fresh start, `/api/start` can return `404 Not ready` until the server has the first catalog. This can take several minutes.
The browser can request loans directly from Kiva during this time.
If the list stays empty, wait for `kl_api_start` in the terminal and reload the page.

Stop Vite before you test the production server locally.

```sh
npm run build
npm start
```

Open [localhost:3000/search](http://localhost:3000/search). The Node server hosts `dist/` and the API on port `3000` unless you set `PORT`.

### Optional services

Keep secrets out of Git and out of `VITE_` variables. The development server reads `.env.local`.
Pass server variables through the environment for `npm start`.

| Service | Configuration |
| --- | --- |
| OpenAI | `OPENAI_API_KEY` enables model requests. **Ask KivaLens** also requires `ASK_KIVALENS_ENABLED=true`. Chat, loan story translations, and age checks can incur charges. |
| Redis | Set `REDISCLOUD_URL`, `REDIS_URL`, or `REDIS_TLS_URL` for catalog snapshots, translation storage, and AI usage records. |
| KivaLens Companion | Set `VITE_COMPANION_EXT_ID` at build time to enable the browser extension controls. See [.env.example](.env.example). |

## Architecture

1. [The shared server](server/klCore.mjs) fetches loans and partners from Kiva at startup and every ten minutes. It can restore a Redis snapshot while fresh data arrives.
2. [The browser client](src/api/kiva.ts) reads the catalog in compressed batches. The React interface filters the results locally as criteria change.
3. [The Vite plugin](server/klDevPlugin.ts) and [the production server](server/prod.mjs) share the API, RSS feeds, upstream proxies, and [assistant](server/aiChat.mjs).

[React Router](src/App.tsx) uses paths such as `/search` and `/loans/:id`.
[The route map](server/routeMap.mjs) defines the URLs. [The startup script](public/boot.js) preserves old bookmarks such as `#/search`.
The TypeScript client uses [Zustand stores](src/stores), [shared controls](src/ui), and [Sass styles](src/styles).

## Tests and contributions

```sh
npm test
npm run i18n:check
npm run lint
```

The lint command reports existing problems. The release gate compares the count with the [current baseline](scripts/lint-baseline.json).
It also runs the [browser tests](src/test) in Google Chrome against the production build with recorded loan data.

Read the [contributor guide](CONTRIBUTING.md) for test data and pull requests.
Maintainers can find the **What’s New** and deployment instructions under [Releases](CONTRIBUTING.md#releases).

## Project history

[@nuclearspike](https://github.com/nuclearspike) maintains KivaLens. The [legacy branch](https://github.com/nuclearspike/kivalens/tree/legacy)
and [v1-legacy tag](https://github.com/nuclearspike/kivalens/tree/v1-legacy) preserve the 2015 version.
