# Working on Operator

Read [HANDOFF.md](HANDOFF.md) first. It covers what Operator is, the owner's standing preferences,
what each tab does, how it's hosted and deployed, how Shopify plugs in, and what's still open.

- **Commands:** `npm run typecheck`, `npm test` (needs `TEST_DATABASE_URL`, which it wipes),
  `npm run db:migrate`, `npm run dev`. New schema goes in a new numbered file in
  `db/migrations/`. Never edit one that has already run.
- **Scope every query by `brand_id`.** Brand isolation is enforced in code.
- **Customer data is Level 1 only:** no names, emails, phones or addresses stored.
- **Copy:** short and plain, with no explanatory sentences under headings, and the main
  words of names capitalised. Label made-up demo numbers as made up.
- **No secrets in code, docs or chat.** Passwords and keys live only in environment
  variables.
- **Ask the owner before** opening pull requests, connecting a store, or changing anything
  live.
