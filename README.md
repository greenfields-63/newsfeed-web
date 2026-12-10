# Newsfeed Web Project

This project is a real-time breaking news aggregator and commentary platform. The Android app scaffolding has been removed; focus is exclusively on the web application located in the `web/` directory.

## 🚀 Deployment Workflow (CRITICAL FOR AI ASSISTANTS & DEVELOPERS)
- **Host:** Cloudflare Pages (custom domain `sethssignals.com`)
- **Source:** Connected to GitHub repository (`origin/main`)
- **Important:** Whenever any changes are made to static files in `web/` (such as `web/public/app.js`, `web/public/index.html`, or `web/public/sw.js`), **changes must be committed and pushed to GitHub (`git push origin main`)** to trigger a Cloudflare Pages deployment. Local edits will not appear live on the web until pushed and built by Cloudflare.
- **Background workers:** `web/news-worker/` deploys separately via `wrangler deploy -c <config>` (three snapshot cron workers + one publisher cron worker). Use `npx wrangler deploy -c <config>` from the `news-worker/` directory.
- **Cache busting:** When modifying `app.js`, bump the version in `index.html` (`?v=20250330-N`) so clients fetch the new build.

## 🏗️ System Architecture & Multi-Repository Map

### Repository Breakdown (CRITICAL)
- **Repository 1 (`greenfields-63/newsfeed-web.git`):**
  - **Deploy Target:** Cloudflare Pages (`sethssignals.com`) & Cloudflare Workers (`newsfeed-snapshot*`).
  - **Contains:** Frontend PWA (`public/`), Pages API Functions (`functions/api/`), Background Cron Workers (`news-worker/`).
- **Repository 2 (`greenfields-63/unified-sports-backend.git`, formerly `worldcup-odds-backend.git`):**
  - **Deploy Target:** Render Backend (`worldcup-odds-backend.onrender.com`).
  - **Contains:** World Cup / US sports scoreboard API, Render RSS Proxy Gateway (`/api/proxy-rss`), and Seth's Signals admin/public routes (`render-signals-routes.js`).
  - **Note:** Changes to the Render backend `/api/proxy-rss`, cache configuration, or Signals routes MUST be synced, committed, and pushed to `unified-sports-backend.git`, NOT only `newsfeed-web.git`.

### Component Flow Diagram

```mermaid
flowchart TD
    subgraph Client ["1. Frontend Layer (Browser / PWA)"]
        UI["sethssignals.com (index.html / app.js)"]
    end

    subgraph Pages ["2. Cloudflare Pages & Functions Layer"]
        PagesAPI["/api/news-snapshot | /api/summary | /api/translate | /api/rss"]
        WorkersAI["Workers AI (Gemma 26B & Llama 3.3 70B)"]
    end

    subgraph Cron ["3. Cloudflare Cron Workers (10-Min Cycle)"]
        WCore["newsfeed-snapshot (Core Direct Outlets + CNN)"]
        WGoogle["newsfeed-snapshot-google (Google Search Outlets)"]
        WReg["newsfeed-snapshot-regional (Regional Outlets)"]
        WPub["newsfeed-snapshot-publisher (Publisher & Briefings)"]
    end

    subgraph R2 ["4. Cloudflare R2 Storage (worldcup-data)"]
        SnapshotR2["Partition & Published Snapshots"]
        TransR2["Translation Caches"]
        SumR2["Slot Briefings"]
    end

    subgraph Render ["5. Render Backend Gateway (Separate Repo)"]
        RenderProxy["worldcup-odds-backend.onrender.com (/api/proxy-rss)"]
    end

    %% Flow connections
    UI -->|1. Fetch Snapshot, Signals & Briefings| PagesAPI
    PagesAPI -->|2. Read Cached Data| R2
    WCore & WReg -->|Direct Fetch| DirectOutlets[Direct Publisher Feeds & CNN Scraping]
    WGoogle -->|Proxy Fetch| RenderProxy
    RenderProxy -->|Egress Gateway| GoogleNews[Google News Search Feeds]
    WCore & WGoogle & WReg -->|3. Warm Translations| PagesAPI
    PagesAPI -->|AI Translation & Briefings| WorkersAI
    WCore & WGoogle & WReg -->|4. Write Partition Snapshots| R2
    WPub -->|5. Merge & Publish Snapshot| R2
```

## 📡 News Snapshot Architecture & Render Bandwidth Optimization
- **CNN Scraping (Cloudflare Worker):** CNN homepage top-story scraping runs 100% directly inside Cloudflare Workers (`fetchCnnFeed`). Render bandwidth for CNN is **0 MB**.
- **Direct Publisher Feeds (Cloudflare Worker):** 13 direct publisher RSS feeds (BBC, Ynet, INN, Times of Israel, Bloomberg, CBS, ABC, Fox, NBC, France 24, MercoPress, RIA Novosti) fetch 100% directly on Cloudflare Workers using Chrome desktop headers (`fetchRssFeed`). Render bandwidth for these is **0 MB**.
- **Google News Search Feeds (Render Proxy Gateway):** 20 Google News search RSS feeds (`news.google.com/rss/search`) route through `fetchRenderProxyFeed` via Render (`worldcup-odds-backend.onrender.com`) to bypass Google's Cloudflare egress IP block. Includes `ALLOWED_HOSTS` hostname verification, 6 MB size cap, and 2-attempt retry loop. Render backend utilizes Express `compression()` middleware (Gzip) and 5-minute memory caching (`RSS_CACHE_MS = 5 * 60 * 1000`), shrinking XML payload transit size by ~80% and keeping Render bandwidth safely under the 5 GB free limit.
- **Canonical Feed URLs & No Overrides:** All 33 news source feed URLs are managed canonically in `sources.json` (GitHub Gist) and `DEFAULT_SOURCES` in `app.js`. Hardcoded code-level `FEED_URL_OVERRIDES` have been completely removed from `news-worker/index.js`, so updating a feed URL in the Gist immediately updates the background snapshot fetchers and the client UI.
- **SSRF Security & Domain Allowlisting (`ALLOWED_HOSTS`):** All outgoing HTTP fetches in `news-worker/index.js` and `functions/api/rss.js` are checked against `ALLOWED_HOSTS` to block SSRF attacks against internal IP ranges. Allowed domains include `news.google.com`, `www.infobae.com`, `www.scmp.com`, `en.mercopress.com`, `www.israelnationalnews.com`, `www.timesofisrael.com`, `www.israelhayom.co.il`, `www.ynet.co.il`, `www3.nhk.or.jp`, `ria.ru`, `tass.com`, `feeds.bbci.co.uk`, `abcnews.go.com`, `feeds.bloomberg.com`, `www.cbsnews.com`, `moxie.foxnews.com`, `feeds.nbcnews.com`, `www.cnbc.com`, `www.cnn.com`, `www.france24.com`, `www.amarujala.com`.

## 🌍 English Translation & Zero-Flash Rendering Pipeline (Workers AI)
- Non-English headlines are translated to English **server-side** by `functions/api/translate.js` using Cloudflare Workers AI (`@cf/google/gemma-4-26b-a4b-it`, thinking disabled).
- **Zero-Flash Rendering:**
  1. **Embedded in Snapshot:** `functions/api/news-snapshot.js` reads per-group translation caches (`newsfeed/translations-cache-{group}.json`), merges them, and includes a `translations` map in the `/api/news-snapshot` response alongside raw feed XML.
  2. **Pre-Render Application:** In `app.js` `refreshNews()`, `snapshot.translations` is applied to all items **before** `renderHeadlines()` runs. English users see translated titles on the very first render — no flash of foreign text, no separate `/api/translate` call.
  3. **Fallback:** `translateItemsForLanguage` remains available as a fallback (used in the settings toggle handler) if a headline is missing from the snapshot's embedded translations.
- **Request contract:** `POST /api/translate` with `{ "target": "en", "items": [{ "id", "text", "lang" }] }` → `{ "translations": { "<id>": "<english>" } }`. Only English is supported server-side; other languages are left to the browser's built-in translator.
- **Batching:** up to 300 items per request, 20 per AI chunk (`MAX_BATCH = 20` in `translate.js`, `WARMUP_CHUNK = 20` in `news-worker/index.js`). Client processes chunks concurrently via `Promise.all`; worker processes chunks with concurrency limit of 3.
- **Caching & Concurrency:** translations are cached in R2 at per-group keys (`newsfeed/translations-cache-core.json`, `newsfeed/translations-cache-google.json`, `newsfeed/translations-cache-regional.json`) plus the shared key (`newsfeed/translations-cache.json`). `translate.js` uses R2 ETag-conditional merge writes (`onlyIf: { etagMatches }` / `etagDoesNotMatch: "*"`) so concurrent batches do not overwrite each other. `news-snapshot.js` also builds `translations` for the `published` fallback path. Browser `localStorage` (`newsfeed_translation_cache`) is capped at 2,000 entries with LRU pruning.
- **Access & Cost Protection:** `POST /api/translate` skips `lang === "en"` items, rejects cross-origin/cross-site browser calls (`Origin` / `Sec-Fetch-Site`), applies per-IP in-memory rate limiting (`15` req/min), and supports optional `TRANSLATE_API_TOKEN` Bearer auth.
- **Cron warm-up:** each snapshot cron worker (core/google/regional, every 10 min) extracts non-English headlines from freshly fetched feeds and POSTs them to `/api/translate` **before** the snapshot is written to R2, so translations are cached before any user can see the headlines. Warm-up has no per-group headline cap. Each chunk retries up to 3 times with 1s/2s backoff; failures are logged via `console.error`.
- **Concurrent deduplication:** `IN_FLIGHT_TRANSLATIONS` map in `translate.js` ensures concurrent requests for the same text share one Gemma call.
- **UI:** the "Translate foreign headlines to English" checkbox (`#translate-to-english`) is checked by default on first run; the choice is persisted in `newsfeed_headline_language`.
- **Diagnostics:** `GET /api/translate` returns cache stats (`entries`, `sizeBytes`, `updatedAt`); `POST` with `"debug": true` returns per-request `neurons`.

## 🧭 Regional AI Briefing
- `functions/api/summary.js` groups headlines into macro-regions and generates a short English briefing per region with Workers AI (`@cf/meta/llama-3.3-70b-instruct-fp8-fast`).
- **Regions:** Middle East, Europe, Russia & CIS, Asia (East + South), Asia-Pacific, North America, Latin America, Global. Mapping lives in `REGION_OF_SOURCE`.
- **Schedule:** 3 briefings/day aligned to **05:00 / 13:00 / 21:00 UTC** (07:00 / 15:00 / 23:00 Israel time). The publisher cron calls `/api/summary` every 10 min at `:00`; if the current slot is cached it costs 0 neurons, if it's a new slot it generates and caches it. Briefings are generated before any user request — not on first visit.
- **Heuristic Headline Ranking (pre-AI filter):** Before sending to Llama, `dedupeAndTake` scores headlines by:
  - **Source weight:** Reuters/AP/BBC/CNN/Bloomberg = 3×; all others = 2×
  - **Keyword boost (+5):** attack, strike, missile, war, election, policy, sanction, disaster, resign, court, etc.
  - **Keyword penalty (-3):** weather, sports, entertainment, traffic, etc.
  - **Specificity bonus (+2):** headlines containing numbers
  - **Length bonus (+1):** headlines >80 characters
  - Ties broken by recency (newest first). Top 12 headlines per region are sent to Llama.
- **Prompt (Gemini wire-service style):** "You are a wire-service news editor writing an executive briefing." Strict grounding rules (only headline facts), editorial rules (merge related stories, prioritize major developments, no fluff), and an inference allowance (may note significance directly implied by headline text).
- **Parameters:** `max_tokens: 900`, `temperature: 0.2` (0 on retries), `mapWithLimit` concurrency 2 across regions.
- **Cached & Deduplicated:** stored in R2 at `newsfeed/summaries/v9/{slot}.json`, generated once per slot and shared by all readers. `IN_FLIGHT_SUMMARIES` prevents duplicate Llama runs if concurrent requests hit a new slot simultaneously, and `extractFeedItems` filters out headlines older than 24 hours (or >10 minutes in the future).
- **Output format** is plain text (`LEAD:` line + `- bullet` lines). Up to 12 headlines are used per region per brief. All output is English-only; non-Latin text triggers retry on all 3 attempts, with a `stripNonLatin` fallback that removes non-Latin characters if all attempts fail.
- **UI:** a collapsible "Regional Briefing" panel. Sub-accordions for each region feature animated chevron disclosure indicators and point counts.

## 📡 Seth's Signals (Analysis & Commentary)
- Independent analysis and commentary rendered above the news feed (`#signals-section`).
- **Static fallback content** is pre-rendered in `index.html` so AdSense crawlers and users see editorial text before JavaScript loads.
- **Backend:** `render-signals-routes.js` (synced into `unified-sports-backend`) provides Bearer-token-authorized CRUD endpoints (`/api/admin/signals`), storing signals in R2 (`newsfeed/signals.json`) with S3/R2 `IfMatch`/`IfNoneMatch` ETag concurrency checks and scoped `express.json({ limit: "16kb" })` parsing. `/api/admin/sources-health` and `publish.js` monitor all 33 sources (including Atom/DC dates `<published>`, `<updated>`, `<dc:date>`), and `/signals-admin` serves with `Cache-Control: no-store`.
- **Public Feed:** `GET /api/signals` returns published signals sorted by `updatedAt` descending, included automatically in the published snapshot payload.

## 🔗 Article URL Resolution
- `functions/api/resolve-google-news-article.js` inspects Google News article redirects and HTML payloads (`data-n-au` / `c-wiz` links) to resolve underlying publisher URLs for seamless translation and direct publisher navigation.

## 📝 Editorial Content (AdSense Compliance)
- 7 original editorial essays as static HTML files in `web/public/`:
  - `editorial-ai-translation.html` — AI translation and the global news diet
  - `editorial-source-diversity.html` — Why source diversity matters
  - `editorial-reading-across-borders.html` — Reading international news
  - `editorial-news-cycle.html` — The 24-hour news cycle
  - `editorial-headlines-not-stories.html` — Headlines vs full stories
  - `editorial-source-selection.html` — How we choose sources
  - `editorial-signals-commentary.html` — Seth's Signals commentary
- All linked from the header ("Editorials" link) and footer navigation.
- `editorial.html` — Editorial Standards page.
- `sitemap.xml` lists all static pages for Google Search Console submission.

## 🔒 AdSense Setup
- Custom domain: `sethssignals.com` (and `www.sethssignals.com`) active on Cloudflare Pages with SSL.
- `ads.txt` at `web/public/ads.txt`: `google.com, pub-2976678829712042, DIRECT, f08c47fec0942fa0`
- AdSense script in `<head>` of `index.html`.
- Branding aligned to "Seth's Signals" throughout (`<title>`, `<h1>`, meta description, footer).

## ⚙️ Workers AI Configuration & Cost
- Workers AI binding: `[ai] binding = "AI"` in `web/wrangler.toml`; R2 binding `NEWS_SNAPSHOT_BUCKET` (bucket `worldcup-data`).
- **Models:** Translation uses Gemma 4 26B (`@cf/google/gemma-4-26b-a4b-it`, thinking off). Briefings use Llama 3.3 70B (`@cf/meta/llama-3.3-70b-instruct-fp8-fast`).
- **Free tier:** **10,000 Neurons/day**, resetting at 00:00 UTC. Workers Paid bills `$0.011 / 1,000 Neurons` above the free allocation.
- **Measured translation cost:** roughly **0.6 Neurons per headline** (Gemma 4, thinking off). Because translations are cached, reader volume does not drive cost — only new/changed headlines do.
- **Measured briefing cost:** roughly **380 Neurons per slot** (~1,140/day for 3 slots × 8 regions), well within the free tier.
- **Typical daily total:** ~5,500–5,700 neurons (translation + briefings), under 60% of the free tier.
- **Measured Nov 24 (actual):** 5.74k total — Gemma translation 4.68k + Llama briefings ~1.06k (~57% of the 10k free tier).

## ⏱️ Time Display & Accessibility
- All times in the UI (snapshot updated, briefing timestamp, headline timestamps, signal timestamps) render in the device's local timezone via browser `Intl` APIs (`toLocaleTimeString`/`toLocaleString`).
- Headlines with `pubDate` more than 10 minutes in the future are rejected (returns `null`) rather than clamped to "now", preventing clock skew from pinning stale items as "Just now". `filterRecentHeadlines` also enforces an upper bound (`pubDate <= now + 10min`).
- The sources settings modal (`#settings-modal`) supports `role="dialog"`, `aria-modal="true"`, `aria-labelledby`, and closing via the `Escape` key.

## Known Limitations
- Translation cache warm-up runs before the snapshot is published to R2; if warm-up fails on a cycle, some headlines may not be pre-translated until the next cycle or live client request.
- Workers AI model cold starts can add latency when a model hasn't been invoked recently.
- The heuristic headline ranking is a pre-filter — the AI makes the final selection, but if the heuristic over-ranks an unimportant story, the AI will still see it in the 12 headlines.
- AdSense review is manual and discretionary; passing structural requirements does not guarantee approval.

## 📝 Update History

### 2026-12-09 — Hardening, Concurrency, and Bug Fixes (`newsfeed-web` & `unified-sports-backend`)
- **Cron Workers (`news-worker/index.js`, `news-worker/publish.js`):**
  - Fixed undeclared `legacyObject` `ReferenceError` on initial snapshot publish.
  - Fixed `.catch(() => {})` returning `undefined` when parsing `translations-cache-{group}.json`, fixed `mapWithLimit` to pass chunk `index`, and guarded `String.fromCodePoint` in XML entity decoding.
  - Updated `checkAndRunWeeklyAudit` to parse Atom/DC dates (`<published>`, `<updated>`, `<dc:date>`) and use R2 ETag conditional writes (`onlyIf`) on `newsfeed/signals.json`.
  - Added optional `TRANSLATE_API_TOKEN` Bearer header support in `warmTranslations`.
- **Pages Functions (`functions/api/`):**
  - `translate.js`: Added R2 ETag-conditional merge writes (`onlyIf`), `lang === "en"` skip, same-origin checks (`Origin` / `Sec-Fetch-Site`), per-IP in-memory rate limiting (`15` req/min), and optional `TRANSLATE_API_TOKEN` auth.
  - `news-snapshot.js`: Added `buildTranslationsMap` to the `published` fallback path and guarded `String.fromCodePoint`.
  - `summary.js`: Added `IN_FLIGHT_SUMMARIES` slot deduplication and 24h headline freshness filtering (`dc:date` supported).
  - `rss.js`: Replaced `redirect: "follow"` with a manual 3-hop redirect loop validating `isAllowlistedHost` on every hop and verifying RSS/Atom XML responses.
- **Frontend (`public/app.js`, `public/index.html`):**
  - Escaped `sourceName`, `sourceColor`, `language`, and translation labels in `renderHeadlines()`.
  - Removed `?_t=${Date.now()}` from `/api/news-snapshot` polls so Cloudflare `s-maxage=5` edge caching works.
  - Awaited `sourcesLoadPromise` in parallel with snapshot fetch, removed duplicate `DOMParser` parse, fixed "All" filter button highlight when filtering by country, and used an `about:blank` placeholder in `openArticle()`.
  - Bumped cache-buster to `/app.js?v=20250330-5`.
- **Render Backend (`render-signals-routes.js` synced to `unified-sports-backend/index.js`):**
  - Scoped `express.json({ limit: "16kb" })` to admin signal write routes, added `IfMatch`/`IfNoneMatch` ETag checks (`409` on conflict), added `cnbc` (33 sources) and Atom/DC date parsing in `/api/admin/sources-health`, added `Cache-Control: no-store` on `/signals-admin`, and removed dead `/api/translate` stub.

### 2026-12-10 — Cloudflare/Render Signals Route Repair (`newsfeed-web`)
- **Problem:** The live Cloudflare Pages deployment was returning the `index.html` app shell for `/api/signals`, protected admin Signals routes, and `/signals-admin` instead of proxying the separate Render backend.
- **Public Signals Proxy (`functions/api/signals.js`):** Added `GET /api/signals`, forwarding requests to `https://worldcup-odds-backend.onrender.com/api/signals`, preserving JSON and returning `502` on Render outage with a 15-second timeout.
- **Admin Signals Proxy (`functions/api/admin/signals.js`, `functions/api/admin/signals/[id].js`):** Added Cloudflare Pages proxies for Render admin `GET`/`POST`/`PUT`/`DELETE` Signals operations, forwarding Bearer authorization and JSON bodies while disabling caching with `no-store`.
- **Admin Dashboard Proxy (`functions/signals-admin.js`):** Added `/signals-admin` as a Cloudflare Pages route that serves the dashboard from the Render backend with `no-store` caching.
- **Deployment:** Deployed and verified the Cloudflare Pages Functions on the custom domain.
- **Live Verification:**
  - `/api/signals` returns `200 application/json` with published Signals.
  - `/api/admin/signals` returns `401 application/json` when accessed without a valid Bearer token.
  - `/signals-admin` returns `200 text/html` and renders the Render Signals dashboard.
- **Preservation:** The route fixes were committed and pushed to `main` at `5cb3e2c` so future Cloudflare Pages deployments retain the Signals proxy paths.