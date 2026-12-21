# Changelog — Novaverse Isolated Cartoon Integration

## Added
- **Isolated Backend Cartoon Module (`server/cartoon/`)**:
  - `server/cartoon/types.ts`: Strict TypeScript interfaces for Cartoon Series, Cartoon Movies, Episodes, Servers, Audio Tracks, Subtitles, Classifier Decisions, and Config.
  - `server/cartoon/allowlist.ts`: Conservative curated allowlists strictly separating Cartoon Series (55 verified titles) and Cartoon Movies (45 verified titles), plus comprehensive Anime franchise, studio, genre, and origin-country denylists.
  - `server/cartoon/classifier.ts`: Fail-closed conservative Cartoon classifier (`classifyCartoonCandidate`) that excludes all Anime series/films, rejects unknown/ambiguous animated titles, and enforces strict Series vs. Movies separation.
  - `server/cartoon/configStore.ts`: Server-side Cartoon configuration store defaulting to OFF (`enabled: false`), SSRF URL validation via `validateExternalHttpUrlSync`, and backend-only `KARTOONS_SERVER_TOKEN` policy enforcement.
  - `server/cartoon/adapters/expertChainsawAdapter.ts`: Isolated Cartoon adapter supporting the `expert-chainsaw` Cloudflare Worker API contract (`/api/series`, `/api/movies`, `/api/search`, `/api/info`, `/api/episode`, `/api/stream`, `/api/movie`) with strict non-anime filtering and exact episode identity verification.
  - `server/cartoon/adapters/kartoonsAdapter.ts`: Compliant Kartoons adapter enforcing server-side-only token policy; never prompts ordinary users for tokens, never bypasses 401/403 authentication, and never fabricates streams or subtitles.
  - `server/cartoon/service.ts`: Cartoon orchestration layer with `selectTracksForServer` for clean per-server audio/subtitle track refresh on server switch.
  - `server/cartoon/routes.ts`: Express router mounted at `/api/cartoon` with public read routes and `requireSuperAdmin`-protected `/admin/config` and `/admin/health` endpoints.
- **Isolated Frontend Cartoon Module (`src/cartoon/`)**:
  - Separate **Cartoon Series** (`/cartoon/series`) and **Cartoon Movies** (`/cartoon/movies`) catalog pages, detail pages (`/cartoon/series/:id`, `/cartoon/movies/:id`), and watch player (`/cartoon/watch/series/:id`, `/cartoon/watch/movie/:id`) with server-change track refresh and honest disabled/error/empty states.
  - `src/cartoon/components/AdminCartoonSettings.tsx`: Dedicated Super Admin Cartoon Provider panel with ON/OFF toggle (default OFF), provider selector, Worker/Kartoons URL settings, read-only token status badge (never displays secret values), health check, and live classifier audit counters.
- **Automated Tests (`tests/cartoon.test.ts`)**:
  - 8 unit and HTTP integration tests proving Anime exclusion, fail-closed ambiguity rejection, Series vs. Movies separation, `expert-chainsaw` filtering, exact episode identity enforcement, server-change audio/subtitle track refresh, Kartoons auth non-bypass, default OFF state, SSRF blocking, and Super Admin route protection.

## Changed (Minimal Surgical Wiring Only)
- `server.ts`: Imported and mounted `cartoonRouter` at `/api/cartoon` (2 lines added).
- `src/App.tsx`: Lazy-loaded `CartoonShell` and mounted `/cartoon/*` route (2 lines added).
- `src/components/Navigation.tsx`: Added **Cartoon Series** and **Cartoon Movies** links to header and mobile drawer.
- `src/components/Footer.tsx`: Added **Cartoon Series** and **Cartoon Movies** footer links.
- `src/pages/Admin.tsx`: Added one isolated `Cartoon Provider` tab mounting `<AdminCartoonSettings />`.
- `.env.example`: Documented server-side Cartoon provider environment variables (no secrets).
- `package.json`: Added `cheerio` dependency and included `tests/cartoon.test.ts` in the `test` script.

## Untouched (Verified via `diff -rq`)
- All 3 Anime APIs (`server/anivault/*`, `server/anivaultClient.ts`, `server/providers/*`, `server/renimeClient.ts`).
- Movie Scraper and Movies UI (`src/movies/*`, Movie Scraper routes in `server.ts`, Movie Importer in `src/pages/Admin.tsx`).
- Existing Anime pages (`src/pages/Home.tsx`, `Detail.tsx`, `Watch.tsx`, `Search.tsx`, `Discover.tsx`, `Network.tsx`, `Download.tsx`, `Profile.tsx`).
- Existing authentication, Firebase sync, Telegram integration, and VPS Manager.


## 2026-12-17 — BingeAPI Cartoon fallback (branch: novaverse/cartoon-bingeapi-integration)

- Added an opt-in BingeAPI iframe adapter as a secondary playback fallback; it does not replace the existing Cartoon catalogue provider.
- Requires backend `TMDB_API_KEY` for strict TMDB identity resolution and `CARTOON_BINGEAPI_ENABLED=true` or the Super Admin toggle. Both Cartoon master provider and BingeAPI fallback default OFF.
- Resolver requires a unique exact title/year match, TMDB Animation genre, and non-Japanese origin. TV playback additionally verifies the requested season and episode exist before constructing an episode-specific embed URL.
- BingeAPI's server selection and subtitles remain inside its iframe; Novaverse deliberately returns no invented audio/subtitle track metadata.
- Added tests for exact episode validation and Japanese-origin exclusion, plus a branch-scoped GitHub Actions workflow for lint, tests, and build.
- No Anime API or Movie Scraper files intentionally modified. Build/test results must be confirmed from the CI run before merging.
