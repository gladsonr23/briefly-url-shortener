# Linklet URL Shortener

A small URL shortener with click analytics, built with Node.js, Express, SQLite (`better-sqlite3`) for local development, hosted PostgreSQL for deployment, and plain HTML/CSS/JavaScript.

## Setup

Requires Node.js 22 or newer. Native SQLite bindings may require the platform's supported build tools if a prebuilt binary is unavailable.

```sh
npm install
```

Copy `.env.example` to `.env` and set the values you need. `BASE_URL` should be the public origin used for generated links; it defaults to the request's current origin.

```sh
npm start
```

Visit `http://localhost:3000` for the shortener or `http://localhost:3000/dashboard` for analytics. Without `DATABASE_URL`, the SQLite database is created as `links.db` in the project folder by default. Override its location with `DATABASE_PATH`. When `DATABASE_URL` is set, the app uses PostgreSQL and creates its tables automatically.

## Deploy to Vercel

The GitHub repository is connected to Vercel. The production deployment uses Neon PostgreSQL; set `DATABASE_URL` in the Vercel project environment variables for Production (and Preview if desired), then redeploy. The local SQLite file is intentionally not used in serverless hosting because its filesystem is temporary.

## API

### `POST /api/links`

Create a short link. Accepts JSON with a required `url` and optional `customCode`. Only `http` and `https` URLs are accepted. Codes are 1–32 letters or digits; generated codes are 6 characters. The per-IP limit is 10 requests per 15 minutes.

```json
{ "url": "https://example.com/a/long/path", "customCode": "hello1" }
```

Returns `201` with `{ "code", "url", "shortUrl" }`. Invalid input returns `400`; duplicate aliases return `409`; rate limiting returns `429`.

### `GET /:code`

Records the click timestamp, referrer, and user-agent, then redirects with `302`. Unknown codes show a clean `404` page.

### `GET /api/links`

Lists links with `code`, `url`, `createdAt`, `clicks`, and `shortUrl`.

### `GET /api/links/:code/stats`

Returns the last 7 UTC calendar days of clicks (including zero-click days), the top 5 referrers, mobile/desktop counts inferred from user-agent strings, and total clicks. Unknown codes return `404`.

### `DELETE /api/links/:code`

Deletes a link and its click history. Returns `204`; unknown codes return `404`.

## Screenshot

_Screenshot placeholder — run the app and add a screenshot here._

## Notes

- The dashboard and API are unauthenticated. Anyone who can reach the service can view or delete links.
- The home page's recent links and dashboard list are scoped to the current browser profile using `localStorage`; no account is used. Short links and click analytics remain in the shared database so links resolve for everyone. Clearing this site's browser storage removes the local list, but does not delete links from the service.
- Rate limiting is in-memory and per process; it resets when the server restarts and is not shared between instances.
- Referrers are stored as received from the browser and may contain sensitive URL information.
