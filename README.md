# RUET Preli Triplets API

Hono and TypeScript on Cloudflare Workers, with D1 for SQLite and a private R2 bucket for object storage. Production runs at <https://ruet-preli-triplets.cseju.cloud>.

## Local development

Use Node.js 22.18 or later and npm.

```sh
npm ci
npm run db:migrate:local
npm run dev
```

Wrangler emulates the D1 and R2 bindings locally. Try the API with:

```sh
curl -fsS http://localhost:8787/health
curl -fsS http://localhost:8787/hello
```

Run `npm run typecheck` to regenerate the bindings from Wrangler configuration and type-check the app and tests. Run `npm test` to exercise the response contracts, dependency failures, and CORS.

## API

| Method and path | Behavior |
| --- | --- |
| `GET /health` | Returns HTTP 200 if the Worker can handle requests. It skips D1 and R2. |
| `GET /hello` | Executes a read-only D1 query and lists up to one R2 object. Returns HTTP 200 when both operations succeed or HTTP 503 with separate `database` and `storage` statuses. |

The status endpoints use `Cache-Control: no-store`. CORS allows any origin for the public read-only API.

## Deployment

Copy `.env.example` to `.env` if it does not exist. Set `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` for the account that owns the custom domain's Cloudflare zone. The deployment script reads these credentials from the local file and passes them to Wrangler for authentication. Keep `.env` local.

```sh
npm run deploy
```

Deployment reuses the named D1 and R2 resources, requests the Asia-Pacific hint when creating them, applies pending remote D1 migrations, and deploys the Worker. Wrangler registers the custom domain, and Cloudflare manages the DNS record and TLS certificate. The first provision records the database UUID in `wrangler.jsonc`, which this project keeps in JSON syntax.

Use `./deploy.sh provision` to provision the bindings without deploying. Use `npm run db:migrate:remote` to apply pending production migrations on their own. Add new SQL migrations under `migrations/`.

- `src/index.ts` wires shared middleware and routes.
- `src/routes/status.ts` implements liveness and dependency checks.
- `wrangler.jsonc` defines the Worker, bindings, observability, and custom domain.
