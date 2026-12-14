# Briefly — URL shortener with click analytics

![Briefly analytics dashboard](dashboard.png)

Shorten URLs and see how they perform with click, referrer, and device analytics.

**Stack:** Node.js, Express, SQLite (`better-sqlite3`) locally, PostgreSQL in production, and plain HTML/CSS/JavaScript.

[Open the live dashboard](https://briefly-url-shortener-mu.vercel.app/dashboard)

## Setup

Requires Node.js 22 or newer.

```sh
npm install
npm start
```

Open `http://localhost:3000` for Briefly or `http://localhost:3000/dashboard` for analytics. Copy `.env.example` to `.env` to configure environment values. `PORT` defaults to `3000`; `BASE_URL` defaults to the request origin. Without `DATABASE_URL`, local development uses SQLite and creates `links.db` in the project folder by default. Set `DATABASE_PATH` to change its location. With `DATABASE_URL`, the app uses PostgreSQL.

## API

### `POST /api/links`

Create a short link. JSON body: `{ "url": "https://example.com/a/long/path", "customCode": "hello1" }`; `customCode` is optional. Only `http` and `https` URLs are accepted. Codes are 1–32 letters or digits; generated codes are 6 characters. The per-IP limit is 10 requests per 15 minutes.

Returns `201` with `{ "code", "url", "shortUrl" }`. Invalid input returns `400`, duplicate aliases `409`, and rate limiting `429`.

### `GET /:code`

Records click time, referrer, and user-agent, then redirects with `302`. Unknown codes show a clean 404 page.

### `GET /api/links`

Lists links with `code`, `url`, `createdAt`, `clicks`, and `shortUrl`.

### `GET /api/links/:code/stats`

Returns clicks for the last 7 UTC calendar days (including zero-click days), top 5 referrers, mobile/desktop counts inferred from user-agent strings, and total clicks. Unknown codes return `404`.

### `DELETE /api/links/:code`

Deletes a link and its click history. Returns `204`; unknown codes return `404`.

## Deployment

The production deployment uses Neon PostgreSQL. Set `DATABASE_URL` in the Vercel project environment variables for Production (and Preview if needed), then redeploy. SQLite is for local development; serverless filesystem storage is temporary.

## Notes

- The dashboard and API are unauthenticated. Anyone who can reach the service can view or delete links.
- Recent links and the dashboard list are scoped to the current browser profile using `localStorage`; no account is used. Short links and click analytics remain in the shared database. Clearing browser storage removes the local list but does not delete links from the service.
- Rate limiting is in-memory per process and resets when the server restarts; it is not shared between instances.
- Referrers are stored as received from the browser and may contain sensitive URL information.
