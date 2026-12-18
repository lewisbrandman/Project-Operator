# Operator

The operating platform for fashion brands on Shopify. One website where the people who run the business plan, allocate and merchandise. Shopify stays the record of transactions.

This first cut builds the foundation and the **allocation** module, the first module in the [product plan](https://claude.ai/artifact/LPkrg92WZ3JaRc8szDvTt9):

- **Shopify connection.** OAuth install with expiring offline tokens, encrypted at rest. A bulk sync of locations, products, variants, stock in four states, and a year of online and POS orders. Webhooks for uninstall, bulk completion and stock changes, plus a nightly catch-up sync.
- **Trading view.** Last week's net sales by channel, category cover and sell-through, and best sellers with cover status.
- **Weekly replenishment.** Stores are graded A, B or C on sales. Size curves are built per category and grade. Each store's demand per size is estimated, correcting for weeks it was out of stock. Min and max targets come from weeks of cover plus a display minimum for core sizes. When the warehouse is short, stock is rationed to the stores with the least cover.
- **First allocation of new drops.** Units per option by store grade, split across sizes by the size curve. A share of the drop is held back for replenishment and the web.
- **Review queue.** Every line shows why it's there. Exceptions come first, quantities can be edited with a reason, and you approve the whole run at once.
- **Action writer.** Approved runs become one Shopify transfer per warehouse and store, created ready to ship. Every write goes through one table, keyed for idempotency and audited.

## Run it locally

You need Node 20.9 or later, and Postgres 16 (Docker works).

```bash
docker compose up -d                 # or point DATABASE_URL at any Postgres
npm install
cp .env.example .env.local           # then fill in OPERATOR_ENCRYPTION_KEY (see the comment)
npm run db:migrate
npm run db:seed-demo                 # a fictional brand with 26 weeks of history; prints a password
npm run dev                          # http://localhost:3000
npm run jobs:work                    # in a second terminal: runs background jobs
```

Sign in as `demo@operator.test` with the password the seed printed. Then go to **Allocation → Run replenishment**.

To create your own brand and owner login:

```bash
npm run user:create -- --email you@brand.com --name "Your Name" --brand "Brand name"
```

## Connect a Shopify store

1. Create an app in the Shopify Dev Dashboard, distributed as a custom app for the store.
2. Set the app URL to `APP_URL`. Add `APP_URL/api/shopify/callback` as an allowed redirect URL.
3. Request the scopes in `SHOPIFY_SCOPES`. Reading orders needs **protected customer data access, level 1**. Operator stores no customer names, emails, phone numbers or addresses.
4. Point the mandatory privacy webhooks (`customers/data_request`, `customers/redact`, `shop/redact`) at `APP_URL/api/webhooks/shopify`.
5. Put the client ID and secret in `SHOPIFY_API_KEY` and `SHOPIFY_API_SECRET`.
6. Sign in to Operator as an owner, open **Settings**, enter `store.myshopify.com` and choose **Connect Shopify**.

The first sync starts straight away. Check each location's kind (store or warehouse) in Settings: Operator guesses kinds from location names.

Shopify needs a public HTTPS URL for OAuth and webhooks, so for local testing use a tunnel such as Cloudflare Tunnel or ngrok.

## Deploy

The app is built to run on Vercel with Postgres on Neon or Supabase:

- Set the environment variables from `.env.example`.
- Run `npm run db:migrate` against the production database.
- `vercel.json` schedules `/api/jobs/tick` every 5 minutes and `/api/jobs/nightly` daily. Vercel sends `CRON_SECRET` as a bearer token. A 5-minute cron needs a paid Vercel plan. Any scheduler that calls these endpoints with the header also works.

## Tests

```bash
npm test          # allocation engine, Shopify signatures and mappers, crypto
```

Set `TEST_DATABASE_URL` to a throwaway database to also run the end-to-end test. That test ingests Shopify bulk lines, plans a run, then edits and approves it, and checks each transfer is written exactly once. **The test wipes that database.**

## How the code is laid out

```
db/migrations/            SQL schema; every table carries brand_id
src/lib/allocation/       pure planning engine (grading, size curves, demand, replenish, first allocation)
                          + load.ts (reads Postgres) and runs.ts (persist, edit, approve)
src/lib/shopify/          OAuth, token refresh, GraphQL client, bulk queries, ingest, webhooks, transfers
src/lib/writer/           the action writer: the only code that changes Shopify
src/lib/trading/          trading view queries
src/lib/jobs.ts           Postgres job queue (skip-locked, retries with backoff)
src/app/(app)/            signed-in pages: trading, allocation, settings
src/app/api/              Shopify install and callback, webhooks, cron endpoints
scripts/                  migrate, seed demo, create user, local job worker
```

## Known gaps and assumptions

- **Not yet run against a live Shopify store.** Everything is built against Shopify's API version 2026-10 docs and tested with recorded bulk lines, but needs a development store before Psycho Bunny's.
- The refresh-token request uses the standard OAuth form (`grant_type=refresh_token`). Confirm it against a development store.
- Weeks run Monday to Sunday in UTC. The brand's own time zone isn't applied yet.
- Stock-out correction needs about four weeks of nightly snapshots after the first sync. Until then, every week counts as in stock, and the review page says so.
- Allocation is a transparent greedy planner in TypeScript, not the OR-Tools optimiser in the plan. It is easier to explain line by line. Swap it in later if rationing gets harder.
- Orders arrive in the nightly incremental sync, not by webhook. That is enough for weekly allocation.
- Brand isolation is enforced in code (every query is scoped by `brand_id`). Postgres row-level security is still to come.
- Transfers are split at 250 lines. Shopify documents no limit; this keeps transfers easy to pick.
- Not built yet: push-and-pull merchandising and marketing, NuORDER, in-season buying, Ask Operator.
