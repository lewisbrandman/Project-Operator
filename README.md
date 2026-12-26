# Operator

The operating platform for fashion brands on Shopify. One website where the people who run the business plan, allocate and merchandise. Shopify stays the record of transactions.

It has six tabs: Hub, Marketing, Merchandising, Allocation, Finance and Suppliers. **Start with [HANDOFF.md](HANDOFF.md)**: what is built, how it runs, the owner's standing preferences and what is still open.

- **Shopify connection.** OAuth install with expiring offline tokens, encrypted at rest. A bulk sync of locations, products, variants, stock in four states, and a year of online and POS orders. Webhooks for uninstall, bulk completion and stock changes, plus a nightly catch-up sync.
- **Trading view.** Last week's net sales by channel, category cover and sell-through, and best sellers with cover status.
- **Weekly replenishment.** Stores are graded A, B or C on sales. Size curves are built per category and grade. Each store's demand per size is estimated, correcting for weeks it was out of stock. Min and max targets come from weeks of cover plus a display minimum for core sizes. When the warehouse is short, stock is rationed to the stores with the least cover.
- **First allocation of new drops.** Units per option by store grade, split across sizes by the size curve. A share of the drop is held back for replenishment and the web.
- **Review queue.** Every line shows why it's there. Exceptions come first, quantities can be edited with a reason, and you approve the whole run at once.
- **Action writer.** Approved runs become one Shopify transfer per warehouse and store, created ready to ship. Every write goes through one table, keyed for idempotency and audited.
- **Merchandising: what sells, rises.** Each region gets its own order of styles. A sale in a region puts that style at the top there within 30 seconds, because `orders/create` webhooks are written straight away and tagged with the store's province or state. Below the latest sales, styles rank on how fast they sell in the region and everywhere. Sales lose half their weight every 48 hours, and new styles get a lift. Each style gets a call:
  - **Push:** the hottest 20%.
  - **Clear:** slow, with too much stock. These get every 6th place.
  - **Pull:** a stock promise it can't keep: too few sizes online, a key size out, too few units or under three weeks of cover. These are held back.
  - **Hold:** everything else.

  Merchandisers can pin, push, bury or hide a style in one region or everywhere. The page shows what each region's shoppers see, the ranking with its reasons, and the latest sales. It refreshes every 30 seconds.
- **Rules.** Nine rules set each style's place, in order, and every style records the rule that placed it (`src/lib/merch/rules.ts`). A merchandiser's own call beats them all. Each rule can be switched off and has its own settings on the Merchandising page.
  1. **Stock promise:** held back from the top, and any push withdrawn, when under 60% of sizes are online, a key size is out online (the fewest sizes that make up 60% of the category's units), stock online is under 6 units, or cover is under 3 weeks. A front door held back is flagged to refill first.
  2. **Sold here:** one of the top places in that region for 24 hours.
  3. **Looked at, not bought:** among the most viewed, with half the usual adds to cart or fewer. Buried until it converts.
  4. **Converts, few see it:** buys from views half as well again as most, seen less than most. Pushed up.
  5. **Interest rising:** views up by half on the week before. Pushed up.
  6. **Selling fastest:** the hottest 20%. Pushed.
  7. **Too much stock:** every 6th place.
  8. **Carted, not bought:** goes on the cart-recovery email list.
  9. **Front door** (off by default): in a region where under 40% of orders come from returning customers, a style family whose first-time buyers come back more than buyers like them is pushed, if 80% of its sizes are in stock online. It waits for a holdout test because it may mark good customers rather than make them.

  Engagement rules compare a style with the other styles in the same region, and only once it has 30 views in 7 days.
- **Online engagement.** The web pixel in `extensions/operator-pixel` counts collection impressions, product views, adds to cart and purchases for each variant and posts them to `POST /api/storefront/events`. Operator keeps hourly counts per style, colour and region (`engagement_buckets`), with the region from the request's geo headers. These counts keep no browser id, IP address or anything else about the shopper (visits, below, are kept apart). The pixel runs only for shoppers who allow analytics, and Operator turns it on at install with `webPixelCreate` (scopes `write_pixels`, `read_customer_events`). The table also takes `ga4` and `import` sources.
- **On the site.** `GET /api/storefront/rail?shop=…` returns the shopper's regional order: handles, variant ids and badges such as "Just sold in Ontario", never sales figures. The region comes from the host's geo headers (Vercel or Cloudflare), or from the market country. The theme app extension in `extensions/operator-storefront` adds an **Operator rail** block that draws the cards from the store's own product data, in the shopper's currency. To preview another region, add `?operator_region=CA-ON` to any store page.
- **Marketing.** Three views: **Customer base** (the audit), **Outreach** (customers the brand knows) and **Shoppers on the site** (anonymous visits, below). Orders carry Shopify's customer id and nothing else about the customer (scope `read_customers`; wholesale and guests carry none). Each night, and after each order sync, `refreshCustomerValues` in `src/lib/marketing/customers.ts`:
  - fits a modified BG/NBD model (a customer may stop after any order, the first included) and Gamma-Gamma on net spend, in `src/lib/marketing/ltv.ts`, with no Python needed;
  - scores each customer's chance of still buying, expected orders and net sales over 52 weeks, and puts them in a segment: best, new, due a second order, regulars, slipping, lapsed. One-order customers are judged against the brand's own days-to-second-order curve;
  - scores each style family as a **front door**: how often its first-time buyers order again within 90 days, against buyers who started in the same channel, at the same discount and in the same month, shrunk toward the average by 100 buyers;
  - measures how many store orders carry a customer, and each region's share of orders from returning customers;
  - records each customer's share of units bought at full price (95% of the price or more) and what their first order held, and what customers who started with each style family bought in their second order (`second_order_picks`).

  **Customer base** is the customer-base audit of Fader, Hardie and Ross (`src/lib/marketing/audit.ts`), read from each order's date, amount and customer id: customers this year in ten groups by spend; this year against last, split into new customers, returning ones and sales with no customer record (customers × orders each × spend per order); the share with a second order by each day after the first, with the Second order rule's message days marked; cohorts by quarter compared at the same age; and each month's sales by the half-year customers first bought in. The first sync reads three years of orders for it, which needs the `read_all_orders` scope (Shopify otherwise gives 60 days).

  **Outreach** shows segments, front doors, regions and four lists as CSVs of Shopify customer ids:
  - **Second order:** one order, past the brand's median gap to a second and not yet lapsed. A first message at the median gap and a second at day 60 (at least three weeks later). The CSV says which message is due, their first style and size, three styles to suggest (what customers who started with that style most often bought next, in stock online in their size, never the same style) and whether a discount is allowed (none if they paid full price).
  - **Protect full price:** two or more orders, 80% or more of units at full price. Left out of markdown emails and cart discounts.
  - **Win back the valuable** and **Both channels.**

  Each list holds back a stable random 10–15% (for Protect full price, a held-back customer gets the usual discounts), so its real effect can be measured. A `customers/redact` webhook removes the customer's id from orders and scores and keeps only a hash, so a later sync can't bring it back.
- **Shoppers on the site (anonymous visits).** For shoppers who allow analytics, the pixel also sends Shopify's browser id and the page each visit starts on (path and the referring host). `recordVisit` in `src/lib/marketing/visits.ts` keeps the id only as a hash with the brand's own salt (`brands.visitor_salt`), joins events less than 30 minutes apart into one visit (`shopper_visits`, `visit_events`), and the nightly job deletes visits after 30 days. The pixel forgets the id if the shopper withdraws consent. From the last 14 days Operator learns:
  - which first look leads to a purchase in the same visit, shrunk toward the average by 200 visits;
  - which style shoppers who viewed one style went on to buy (lift over the average buying rate);
  - where visits start, what sent them, and how often return visits buy.

  When the storefront rail is asked with `sid`, it reorders the region's cards for that browser: styles that go with what it viewed first, then its favourite categories and what it looked at; anything it bought in the last 30 days drops out. One browser in ten, chosen by its hash and kept there, sees the region's order instead, and the **Shoppers on the site** view under Marketing compares the two groups' buying rate and sales per visit with a p-value.
- **Suppliers.** Each supplier record holds:
  - terms: lead time, deposit, balance days, currency, minimum order;
  - delivery record: share of orders on time and actual lead time;
  - open purchase orders;
  - how their styles are selling.

  A purchase order moves from placed to in production, shipped and received. Moved due dates are kept in the supplier's activity. A new order is split across sizes by the last 26 weeks of sales.
- **Finance.** Covers:
  - net sales, gross margin and discount by channel, for 4, 13 or 26 weeks;
  - a best, base and worst case for the next weeks (the open-to-buy horizon, 12 by default): net sales, gross margin and stock at cost by week, the base case as a dashed line and the range from worst to best as a hatched band; a table of the three cases; and bars showing which assumption moves gross margin most;
  - stock at cost and retail, and stock turn;
  - open-to-buy by category, from the base case and the stock you want to end with;
  - cash going out to suppliers month by month, from their deposit and balance terms.

  **Best, base and worst case.** One shared set of assumptions, each measured by the tab it belongs to (`src/lib/scenarios`):

  | Tab | Assumption | What it moves |
  |---|---|---|
  | Trading | Growth on last year, per channel (last 13 weeks against the same weeks last year) | Each channel's sales: the same weeks last year, smoothed over three weeks, grown at this rate. Without a year of history, the last eight weeks' average |
  | Allocation | Store in-stock rate (share of the sizes each store carries with stock) | Store sales, in proportion |
  | Merchandising | Online conversion (orders per product view, Operator pixel) | Online sales, in proportion |
  | Merchandising | Average discount, stores and online | Retail gross margin |
  | Marketing | Customers back within a year | Sales from returning customers, in proportion |
  | Suppliers | Days late per delivery | When stock on order lands: stock and open to buy |

  Worst and best start from how much each measure has moved: 1.28 standard deviations either side (about one week in ten falls outside), within a floor and a cap. The worst case puts every assumption at its worst at once; the best case every one at its best. Each tab shows its own assumptions at its foot, with what they do to the next weeks; Finance shows them all. Anyone can type over a value and watch every case follow; owners and admins save it, and the saved value then holds on every tab until someone sets it back to measured (table `scenario_assumptions`).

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

To demo on a real brand's range, build a catalog from its public Shopify feed and seed on it. Only the products, colours, sizes, prices and photos are real; sales, stock, stores, suppliers, orders, customers and site visits are still made up.

Product photos in the hub show each product lying flat, on its own, with no model, since that reads fastest in a table or a ranking. The Shopify sync and the catalog script keep the photo whose file name marks it as flat (`_F1`, `flatlay`, `laydown`, `ghost`, `packshot`) or whose alt text says so, and fall back to the featured photo when a product has none (`src/lib/product-images.ts`). The storefront rail keeps the store's own featured photo. In the Psycho Bunny demo, two colourways had no flat photo, so the catalog uses a sister colourway of the same style: Classic Crew Neck Tee in Deep Burgundy (not Pastel Yellow) and Olek sweatshirt in Black (not Floaty Blue).

```bash
npx tsx scripts/catalog.ts --store www.psychobunny.com --out db/demo/psycho-bunny.json   # already saved in the repo
npm run db:seed-demo -- --catalog db/demo/psycho-bunny.json --brand "Psycho Bunny"
npx tsx scripts/demo-engagement.ts      # redo only the made-up engagement; the seed already runs it
npx tsx scripts/demo-customers.ts       # redo the made-up customers, with 2.5 years of earlier orders, and their scores; the seed already runs it
npx tsx scripts/demo-visits.ts          # redo only the made-up site visits; the seed already runs it
npx tsx scripts/demo-stock-promise.ts   # a key size out and a style running low, for the Stock promise rule; the seed already runs it
```

To create your own brand and owner login:

```bash
npm run user:create -- --email you@brand.com --name "Your Name" --brand "Brand name"
```

## Connect a Shopify store

1. Create an app in the Shopify Dev Dashboard, distributed as a custom app for the store.
2. Set the app URL to `APP_URL`. Add `APP_URL/api/shopify/callback` as an allowed redirect URL.
3. Request the scopes in `SHOPIFY_SCOPES`. Reading orders needs **protected customer data access, level 1**, and orders older than 60 days need `read_all_orders`, which a public app must request from Shopify. Operator stores no customer names, emails, phone numbers or addresses.
4. Point the mandatory privacy webhooks (`customers/data_request`, `customers/redact`, `shop/redact`) at `APP_URL/api/webhooks/shopify`.
5. Put the client ID and secret in `SHOPIFY_API_KEY` and `SHOPIFY_API_SECRET`.
6. Sign in to Operator as an owner, open **Settings**, enter `store.myshopify.com` and choose **Connect Shopify**.

For online sales to count in their region, set `SHOPIFY_READ_SHIPPING_REGION=true`. Operator then reads only the province and country of the shipping address. This needs Shopify's level 2 protected customer data access, which covers addresses. With it off, which is the default, store sales count in their region and online sales count everywhere.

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
src/lib/merch/            regional ranking engine (rank.ts), regions, loaders, storefront payload
src/lib/suppliers/        supplier and purchase-order rules (logic.ts) and queries
src/lib/finance/          open-to-buy (otb.ts) and finance queries
src/lib/scenarios/        best, base and worst case: the model (model.ts, runs in the browser too) and what each tab measures (load.ts)
src/components/scenarios/ the cases, charts and assumption tables; src/preview/ brings them to life in the read-only preview
extensions/               Shopify theme app extension: the Operator rail block
src/lib/jobs.ts           Postgres job queue (skip-locked, retries with backoff)
src/app/(app)/            signed-in pages: trading, allocation, merchandising, suppliers, finance, settings
src/app/api/              Shopify install and callback, webhooks, cron endpoints, storefront rail
scripts/                  migrate, seed demo, create user, local job worker
```

## Known gaps and assumptions

- **Not yet run against a live Shopify store.** Everything is built against Shopify's API version 2026-10 docs and tested with recorded bulk lines, but needs a development store before Psycho Bunny's.
- The refresh-token request uses the standard OAuth form (`grant_type=refresh_token`). Confirm it against a development store.
- Weeks run Monday to Sunday in UTC. The brand's own time zone isn't applied yet.
- Stock-out correction needs about four weeks of nightly snapshots after the first sync. Until then, every week counts as in stock, and the review page says so.
- Allocation is a transparent greedy planner in TypeScript, not the OR-Tools optimiser in the plan. It is easier to explain line by line. Swap it in later if rationing gets harder.
- Orders arrive by `orders/create` webhook as they happen, then the nightly sync overwrites them with the full record, including refunds and edits.
- Shopify sorts a collection the same way for everyone. So the regional order reaches shoppers through the Operator rail block, not the collection grid. Writing the overall order back to collections, and sending labels to ads and email, are next.
- The storefront endpoint is public and cached for 30 seconds per region. It has no rate limit yet.
- Suppliers and purchase orders live in Operator. They aren't synced to or from another system yet. Payments are scheduled from the terms, but Operator doesn't record whether they were paid.
- Margin uses each product's current unit cost in Shopify, not the cost when it sold.
- Brand isolation is enforced in code (every query is scoped by `brand_id`). Postgres row-level security is still to come.
- Transfers are split at 250 lines. Shopify documents no limit; this keeps transfers easy to pick.
- Not built yet: ad and email labels, NuORDER, in-season buying, Ask Operator.
