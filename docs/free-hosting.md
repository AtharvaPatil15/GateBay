# Host GateBay for free

Two free services run the demo: **Render** runs the app and **Neon** keeps the database. You sign up for both yourself. Neon says it needs no card. Render's pages do not say, so check when you sign up.

Limits checked on the providers' pages on 27 December 2026. They change, so look again before you rely on them.

## What you get, and what you don't

| | Free plan |
|---|---|
| Address | `https://YOUR-NAME.onrender.com`, with HTTPS. Your own domain also works |
| When nobody visits | The app sleeps after 15 minutes. The next visitor waits about a minute |
| Running time | 750 hours a month: one app can run all month |
| Database | 1 GB, and it does not expire. It pauses after 5 quiet minutes and wakes by itself |
| Photo reading | **Not included**: it needs more memory. The guard types the plate, and the app says so |
| Uploaded photos | Lost when the app sleeps. Fine for the demo |
| Worker (timers, clean-up) | Runs inside the app, so it also sleeps. It catches up when it wakes |

This is for the demo only, with invented data. The app and the worker share one container, so someone who broke into the app could also use the worker's database account, which sees every building. A real building needs the setup in [deployment.md](deployment.md), which keeps them apart.

**Tip for interviews:** open the link a few minutes before you share your screen, so it is awake.

## Steps

You need this repository on your computer with Node, and about 20 minutes.

### 1. Make the database

1. Sign up at neon.com and create a project. Choose **Postgres 17** and the region **Singapore**.
2. Press **Connect**. Turn **Connection pooling off**. Copy the connection string.

### 2. Prepare it

```sh
npm ci
npm run free:setup
```

The first run makes a private file called `.env.free`. Paste the connection string after `DATABASE_URL_ADMIN=`, save, and run it again:

```sh
npm run free:setup
```

It ends with "The database is ready". It also writes the four values you need next into `.env.free`. Never share or commit that file; git already ignores it.

### 3. Start the app

1. Sign up at render.com with GitHub.
2. Choose **New**, then **Blueprint**, then this repository. Render reads `render.yaml` by itself.
3. Fill in what it asks for:

| Name | Value |
|---|---|
| `DATABASE_URL_APP`, `DATABASE_URL_WORKER`, `DATABASE_URL_AUDIT_RETENTION`, `APP_SECRET` | From `.env.free` |
| `APP_URL` | The app's address, such as `https://gatebay.onrender.com`, with no `/` at the end and no path (only the site's address; anything else makes visitor pass messages fail) |
| `DEMO_CONTACT` | How visitors can reach you |
| `DEMO_REPO_URL` | The address of this repository |

4. Press **Apply**. The first build takes several minutes.

If Render gives the app a different address, change `APP_URL` to it and save. Links in the demo are wrong until it matches.

### 4. Check it

- `/api/health` says `"database":"ok"` and `"worker":"ok"`. `"reader":"down"` is expected.
- `/demo` starts, and the unknown-car story works to the end.
- The limits see real visitors. Start three demos from one browser, one after another in private windows, then try a fourth: it must be refused. Then open `/demo` on your phone with Wi-Fi off: it must start. If the phone is refused too, every visitor looks the same to the app. Change `CLIENT_IP_HEADER` in Render to what Render's documentation names for the visitor's address.

## Later

- **Update:** when a change on `main` passes its checks, Render deploys it by itself. If the change has a new folder in `db/migrations`, run `npm run free:setup` **before** you merge it.
- **Stop new demos at once:** set `DEMO_MODE` to `false` in Render.
- **Costs:** Render says it suspends free services at a limit when there is no card on the account. With a card, it can charge for extra traffic.

## If you want it always on, still free

Oracle's free server (2 Arm processors, 12 GB) runs the full setup from [deployment.md](deployment.md), without sleeping. It is harder: Oracle checks a real credit or debit card, the region cannot be changed later, free servers are often "out of capacity", and a server that stays nearly idle for 7 days can be taken back. Arm has not been tested with GateBay.

## How this was tested

On a local computer with the free plan's limits (512 MB of memory, a tenth of a processor) and a PostgreSQL 17 whose owner is not a superuser, as on Neon: ready in 6 to 17 seconds, about 280 MB used, and five visitors, three of them at once, completed the story with no step over 4 seconds. The visitor's address header was checked against Render itself: Cloudflare stands in front, and refuses a request that brings its own `CF-Connecting-IP`. The app has not been run on Render or Neon themselves.
