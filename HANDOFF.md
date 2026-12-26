# Operator: handoff

Written 26 December 2026 for whoever picks this work up next, including a new Claude
starting from this repository alone. It covers what Operator is, what the owner wants and
how they like it done, what each tab does, how it runs, what's still open, and how Shopify
plugs in. There are no secrets in this file. Ask the owner for any password or key.

## What Operator is

- A website for the people who run an apparel brand on Shopify (CEO, COO, head of
  merchandising, CFO). It's the one place they plan, allocate, merchandise and look after
  customers. Shopify stays the record of every sale.
- It serves many brands. Brands of about $10M to $300M in revenue are the target. Psycho
  Bunny (men's, Shopify with POS in its stores, wholesale on NuORDER) is the design partner,
  and its catalogue and photos drive the demo.
- The point of difference is the part Shopify doesn't do: **keeping customers**
  (follow-up and outreach), **merchandising** (the right styles at the top of the site for
  each region), **planning** (stock where it sells) and **supplier savings**. Shopify
  already shows sales and same-store growth, so the Hub leads with the value Operator adds.
- Each brand sees only its own data. The Operator team (staff) has a global view of every
  brand. A brand's savings, quotes and suppliers it adds are private to it. The shared
  supplier and lender directory holds public information only.

## How the owner likes it done

- **Plain, short words.** Don't put explanatory sentences under headings. Use simple
  English over jargon. For example, the rule names are "Looked At, Not Bought" and "First
  Buyers Come Back", not "converts, few see it" or "front door". Capitalise the main words
  of names: Customer Base, Follow-Up Email, Outreach, Shoppers on the Site.
- **Everything is for action and the future,** not a report on the past.
- **Every tab says what it runs on.** Each tab shows the inputs it needs ("Runs on"
  chips), because every brand plugs in its own data.
- **Merchandising regions are province or state** (24 of them, "Everywhere" among them),
  never city.
- **Label made-up numbers.** The demo's catalogue and photos are real (from
  psychobunny.com); its sales, stock, customers and suppliers are invented, and the
  "Demo data" tag says so. Never attach invented performance numbers to a real company.
- **Customer data is Level 1 only.** Keep the Shopify customer id and province or country.
  Never store names, emails, phones or addresses. Emails and phones may only be read to make
  salted keys on arrival. Anonymous shoppers are kept only as a salted hash of the browser
  id, for 30 days, with analytics consent.
- **Links must work.** Every supplier, lender and product links to the real thing, and
  product photos open the product on the brand's site.
- **Design:** deep navy (starts at #0B1F3A), inspired by davidprotein.com's editorial
  look, with a condensed serif, a sans and a mono, white pill buttons, and dots and tags for
  status. The owner asked for display type about 10% calmer than the first version.
- **Ask before** creating repositories, opening pull requests, connecting a store, or
  anything that touches a live system.

## What each tab does (as of commit 0378d04 and this one)

Header: `[operator] · brand logo`. The logo is shown white and is set in Settings › Brand;
click it for **All brands** (staff). On the right are Demo data, Settings and Sign out.

- **Hub.** Value tiles: supplier savings, customers kept (against a held-back group),
  merchandising (personal rail against held-back shoppers) and stock moved to where it
  sells. Last week by channel. **Best sellers** (top 20) has a region filter and a time
  frame: 1 week by default, 2 weeks, 1, 3, 6 or 12 months as whole weeks, or custom dates.
  Every photo opens the product on the brand's site.
- **Marketing.**
  - **Customer Base** is the Fader, Hardie and Ross customer-base audit.
  - **Follow-Up Email** is "the only thing in our control", in the owner's words. It's a
    note to each first-time buyer from the merchandising team, sent on the day a typical
    customer comes back on their own: the median gap to an unprompted second order, which
    is refined as data comes in. It's kept to three lines, with no style names, because
    customers don't know them. The subject is "From the {brand} merchandising team".
    1. "Thanks for picking up the tee 30 days ago. How's it wearing?"
    2. "Our view on the merchandising team is that people who buy the tee come back for
       these two. Both are in your size."
    3. "If something else catches your eye, even if it isn't showing in your size online,
       let us know and we'll see if we can make it work."

    Two linked picks follow, chosen from cross-sell data first (lift ≥ 1.2 with 20+
    buyers), then the same look. No discount, no pitch, no promises. The owner called
    longer versions "too cheesy" and "way too AI" and hasn't given a final yes. It exports a
    CSV for the email tool; nothing is sent from Operator.
  - **Outreach**: segments, lists with random holdouts, and second-order picks.
  - **Shoppers on the Site**: anonymous visits and the per-shopper rail, with a 10% holdout.
- **Merchandising.** Each region gets its own order of styles. Eleven plain-English rules
  set each style's place, and each can be switched off with its numbers under Fine-tune:
  Low Stock, Just Sold Here, First Buyers Come Back, Looked At, Not Bought, Few Looks, Many
  Buys, More People Looking, Selling Fastest, Too Much Stock, Left in Cart. Pin, push, bury
  or hide by region. The storefront rail block shows a region's order on the site, by the
  visitor's IP region; the IP is never stored. It can't reorder Shopify's collection grid
  without a theme script.
- **Allocation.** Weekly replenishment and first allocation of new drops, with store
  grades, size curves, a review queue with reasons, and approved runs written to Shopify as
  transfers.
- **Finance.** Line items (net sales by channel, COGS by supplier, marketing, cost of
  capital), best/base/worst cases from past seasons, and open to buy. **Capital** has:
  - what's tied up and the peak;
  - ways to fund the peak, including **your own cash**: when it covers the peak, it shows
    "No borrowing needed";
  - **Without borrowing**: what 12 cash-rich brands do with their cash, and what cash earns
    instead;
  - **What others pay**: 14 kinds of loan with rates disclosed in filings, each linked;
  - **Who to call**: 135 checked lenders and investors with logos, filtered by the brand's
    tags and home country, so a Canadian brand sees the Big Six and a US brand sees Wells
    Fargo, Goldman, Morgan Stanley, Barclays and others.

  Rates live under "Rates and costs" (finance_policies.settings.capital) as public starting
  points; Psycho Bunny's own ABL terms aren't in yet.
- **Suppliers.**
  - **Your Suppliers**: the brand's own suppliers, purchase orders, terms, delivery record
    and website. Demo suppliers are invented names.
  - **Directory**: 295 checked real suppliers in 35 countries, filtered by the brand's tags,
    each with its real website, contact and "Add to your suppliers".
- **Settings.** Brand logo; brand tags (who you dress, what you make), home country and
  shop address, which decide what the directory and lenders show; the table of 7 data
  inputs; Shopify connection; locations and grades; allocation rules.

The seven inputs are Products, Sales, Stock, Customers (from Shopify), Wholesale orders
(Shopify B2B or NuORDER), Site visits (the Operator pixel) and Purchase orders (entered on
Suppliers or from a file).

## How it runs

- **Stack:** Next.js 16 (App Router, server actions), React 19, TypeScript, plain CSS
  (`src/app/globals.css`), Postgres through `pg` with no ORM, SQL migrations in
  `db/migrations` (0001 to 0019, applied by `npm run db:migrate`), a Postgres job queue,
  and vitest (139 tests).
- **Live:** https://project-operator-silk.vercel.app, on Vercel (Hobby plan, project
  "project-operator") with Neon Postgres (free tier, added through the Vercel
  marketplace). The demo sign-in is `demo@operator.test`; its password is the `DEMO_PASSWORD`
  environment variable in Vercel, and the owner knows it.
- **Deploys:** GitHub isn't connected to Vercel, so a push doesn't deploy. Deploy with
  `vercel deploy --prod --yes` from a machine logged in to the owner's Vercel account, or
  connect the repository in Vercel's project settings so pushes to `main` deploy.
  `npm run vercel-build` runs `scripts/deploy-setup.ts` first: migrations, the demo seed if
  the database is empty, the demo logo, the shared directory from `db/directory/`, and
  warming the slow summaries.
- **Hobby plan limit:** crons run once a day (`vercel.json`). A 5-minute job tick needs Pro.
- **Environment variables** are listed in `.env.example`: `DATABASE_URL`, `APP_URL`,
  `OPERATOR_ENCRYPTION_KEY`, `SHOPIFY_*`, `CRON_SECRET`, `OPERATOR_STAFF_EMAILS` (the
  Operator team: they see every brand after a normal password sign-in), and
  `SHOPIFY_READ_SHIPPING_REGION` and `SHOPIFY_READ_CUSTOMER_CONTACT` (both off by default).
- **Locally:** run Postgres (`docker-compose.yml`), copy `.env.example` to `.env.local`,
  then `npm run db:migrate`, `npm run db:seed-demo -- --catalog db/demo/psycho-bunny.json
  --brand "Psycho Bunny"` and `npm run dev`. Tests need `TEST_DATABASE_URL`, and
  `tests/db.test.ts` wipes that database.
- **Neon free is slow:** about 8 times slower than local Postgres. Slow summaries are kept
  in the `page_cache` table and warmed nightly and on deploy.
- **The demo clock** shifts the demo's history forward daily so it always reads as recent
  (`src/lib/demo-clock.ts`).

## The shared directory

- `db/directory/suppliers.json` and `capital.json` hold the research: real suppliers and
  lenders found online, each website opened and matched to the company before
  `verified: true`. Only verified entries show. An entry that leaves a file stops showing
  on the next deploy.
- `src/lib/finance/pricing-ladder.json` and `no-borrowing.json` are copies of the
  research's disclosed loan terms and cash yields, each row with its source.
- To refresh, replace those files and deploy. Contacts are company-published general
  emails or contact pages only, never a person's details.
- **Tags:** for is men, women or kids; makes is apparel, knitwear, denim, activewear,
  outerwear, swimwear, headwear, footwear, accessories or licensed. An entry shows to a
  brand when, in each group the entry is tagged in, they share a tag
  (`src/lib/tags.ts`). Lenders also need the brand's home country in their regions.

## Plugging in Shopify (next step with Psycho Bunny)

Operator has been built against Shopify's API docs (version 2026-10) and tested with
recorded data, but **never run against a live store**. Try a development store first if you
can. Full steps are in the README under "Connect a Shopify store". In short:

1. Create a custom app for the store in the Shopify Dev Dashboard. Set its URL to `APP_URL`
   and allow the redirect `APP_URL/api/shopify/callback`.
2. Request the scopes in `SHOPIFY_SCOPES`. Orders need protected customer data access
   level 1, and more than 60 days of orders need `read_all_orders`. Point the three privacy
   webhooks at `APP_URL/api/webhooks/shopify`.
3. Set `SHOPIFY_API_KEY`, `SHOPIFY_API_SECRET` and `OPERATOR_ENCRYPTION_KEY` in Vercel.
4. Create the real brand and its first user with `npm run user:create -- --email … --name …
   --brand "Psycho Bunny" --role owner`. This makes a new brand, separate from the demo; the
   demo brand can't connect to Shopify. Set its tags and home country in Settings › Brand.
5. Sign in as that user, open Settings, enter `store.myshopify.com` and choose Connect
   Shopify. The first sync starts at once. Then check each location's kind (store or
   warehouse).
6. For the storefront: install the pixel (`extensions/operator-pixel`, turned on at install)
   and add the **Operator rail** block (`extensions/operator-storefront`) to the home and
   collection pages in the theme editor.

Questions for Psycho Bunny that were still open on 26 December:
- A Shopify staff login with permission to develop apps (read-only use).
- Which tool sends their customer emails, and read access to it.
- An export of NuORDER wholesale orders.
- If there's time, an export of Intelo's forecasts. Psycho Bunny already uses Intelo for
  weekly demand forecasting and allocation, so Operator's allocation overlaps it; customers,
  supplier savings, marketing and cost of capital don't.

## Still open

- The owner hasn't given a final yes to the follow-up note's wording.
- Psycho Bunny's real ABL terms and cash for Finance.
- Theme script to reorder the collection grid by region. Today only the rail block does it.
- Ad and email labels (push and pull), NuORDER, in-season buying.
- Postgres row-level security. Brand isolation is enforced in code: every query is scoped
  by `brand_id`.
- Weeks are Monday to Sunday in UTC; the brand's own time zone isn't applied yet.
- The research thresholds (rule numbers, holdout sizes) are starting points the owner
  hasn't confirmed. Keep them tunable.
- Google sign-in was built and then taken out on 26 December at the owner's request. It's
  in the git history (commit 6744dfe) if it's wanted again.

## Where things are

- `src/app/(app)/<tab>/` holds the pages; `src/lib/<area>/` holds the logic and queries.
- `src/lib/merch/rules.ts` holds the merchandising rules; `src/lib/marketing/follow-up.ts`
  the follow-up note; `src/lib/marketing/customers.ts` and `ltv.ts` the customer model;
  `src/lib/finance/capital.ts` funding and rates; `src/lib/directory.ts` the shared
  directory.
- `scripts/` holds migrate, seed-demo, create-user, deploy-setup, load-directory and
  work-jobs.
- Earlier plan documents and research write-ups live in the original Claude account as
  claude.ai links and won't open from another account. This file and the README are the
  record.
