# GateBay

Gate and parking access for multi-company office buildings (portfolio project, synthetic data only). Planning documents are in `docs/`.

## Run it locally

Needs Node 22, npm and Docker.

```
npm install
npm run dev
```

`npm run dev` creates `.env` from `.env.example` if missing, starts the database, applies migrations, seeds synthetic data once and starts the web app at http://localhost:3000.

- Test accounts are written to `.local/credentials.txt` (git-ignored). Managers and company admins also get a one-time code; in development it is printed in the terminal and shown at http://localhost:3000/dev/outbox. Nothing is ever sent.
- `npm test` runs the suite against a separate database (`gatebay_test`).
- `npm run db:reset` wipes and reseeds the development database.
