# Briefly — URL shortener with click analytics

[Live demo](https://briefly-url-shortener-mu.vercel.app/)

Shorten URLs and track clicks, referrers, and devices from the browser that created each link.

![Briefly analytics dashboard](dashboard.png)

## Features

- Short links with optional custom aliases and QR codes.
- Click totals, daily activity, referrers, and device breakdowns.
- Per-browser owner keys protect link lists and analytics.
- SQLite for local use and PostgreSQL for hosted deployments.
- Dark, responsive interface built with plain HTML, CSS, and JavaScript.

**Stack:** Node.js, Express, Helmet, SQLite (`better-sqlite3`), PostgreSQL (`pg`), and plain HTML/CSS/JavaScript.

## Run locally

Requires Node.js 22 or newer.

```sh
npm install
npm start
```

Open `http://localhost:3000` for the shortener or `http://localhost:3000/dashboard` for analytics. To set options, copy `.env.example` to `.env`. `PORT` defaults to `3000`; `BASE_URL` defaults to the current request origin. Without `DATABASE_URL`, the app creates `links.db` in the project directory (override with `DATABASE_PATH`). With `DATABASE_URL`, it uses PostgreSQL.

## Security model

On first load, Briefly creates a random 256-bit owner key and stores it in that browser profile's `localStorage`. The browser sends the key with API requests; the server stores only its SHA-256 hash. Links and analytics are tied to that key. Clearing the site's storage or losing the browser profile key means you lose management access to those links; the service cannot recover the key. Existing links from before this migration have no owner key and can only be managed with `ADMIN_TOKEN`.

Set the optional `ADMIN_TOKEN` environment variable to enable maintainer access. Requests with the matching `X-Admin-Token` can list, inspect, and delete any link, including legacy links. Admin access is disabled when the variable is unset. **Short-link redirects remain public** so anyone with a short URL can open it. Referrer query strings and fragments are removed before storage, and user-agent values are limited to 300 characters.

## API

The browser creates and persists `briefly_owner_key` and sends it in the `X-Owner-Key` header on every API request. Keys must contain at least 32 hexadecimal characters; the UI generates a 64-character key. Requests without a valid owner key receive `401`, except that a matching admin token can replace the owner key on list, stats, and delete requests. A wrong valid owner key on stats or delete returns `404` to avoid revealing whether a link exists. `POST /api/links` always requires an owner key; an admin token cannot create links on its own.

### `POST /api/links`

Create a short link. Body: `{ "url": "https://example.com/a/long/path", "customCode": "hello1" }`; `customCode` is optional. Only `http` and `https` URLs up to 2048 characters are accepted. URLs on the service's own host are rejected. Aliases are 1–32 letters or digits; `api`, `dashboard`, `admin`, `static`, `assets`, `favicon.ico`, and `robots.txt` are reserved. The limit is 10 requests per IP per 15 minutes.

Returns `201` with `{ "code", "url", "shortUrl" }`. Invalid input returns `400`, duplicate aliases `409`, missing/invalid owner keys `401`, and rate limiting `429`.

### `GET /:code`

Public endpoint. Records click time, a referrer without query/fragment, and a user-agent truncated to 300 characters, then redirects with `302`. Unknown or deleted codes show a clean `404` page.

### `GET /api/links`

Lists only links owned by the supplied `X-Owner-Key`, with `code`, `url`, `createdAt`, `clicks`, and `shortUrl`. A matching `X-Admin-Token` lists all links, including legacy rows with no owner hash. Missing credentials return `401`.

### `GET /api/links/:code/stats`

Owner-only, or admin. Returns clicks for the last 7 UTC calendar days (including zero-click days), top 5 referrers, mobile/desktop counts inferred from user-agent strings, and total clicks. Missing credentials return `401`; a link not owned by the caller returns `404`.

### `DELETE /api/links/:code`

Owner-only, or admin. Deletes the link and its click history. Returns `204`; missing credentials return `401`; a link not owned by the caller returns `404`.

All other `/api` routes are limited to 60 requests per IP per minute. Rate limits are in-memory per process and reset when the server restarts; they are not shared between instances.

## Deploy to Vercel

1. In Vercel, choose **Add New → Project** and import `gladsonr23/briefly-url-shortener` from GitHub.
2. Create or select a Neon PostgreSQL database. In the Vercel project's environment variables, add `DATABASE_URL` with the Neon connection string and `ADMIN_TOKEN` with a long, random secret. Set them for Production (and Preview if you use preview deployments). Do not commit these values.
3. Click **Deploy**. Vercel sets `NODE_ENV=production`; `TRUST_PROXY` defaults to `1` in production so rate limits use the client IP passed through Vercel. Set `BASE_URL` only if you want links to use a custom domain.

SQLite is intended for local development; serverless filesystem storage is temporary. When production starts, Briefly safely adds the `owner_hash` column to an existing PostgreSQL or SQLite `links` table. Existing rows retain `NULL` owner hashes and are accessible to the maintainer only through `ADMIN_TOKEN`.

## Notes

- Helmet adds standard security headers and a Content Security Policy that allows the existing same-origin scripts and styles plus the externally hosted Google Fonts.
- The dashboard is private to its owner key, but a public short URL can still be opened and counted by anyone who has it.
- Referrers are stored as origin plus path and may still contain sensitive information in the path.

## License

MIT. See [LICENSE](LICENSE).
