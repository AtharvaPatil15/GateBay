# Putting GateBay online

This puts the public demo (synthetic data only) on one Linux server with Docker. No hosting company has been chosen: any Linux virtual machine works. Commands are run on the server, from the project folder, unless it says otherwise.

## 1. What runs

| Part | Job |
| --- | --- |
| `caddy` | The only thing open to the internet. Gets the HTTPS certificate by itself and renews it |
| `web` | The app. Run one. The limits are shared through the database, but several at once have not been tested |
| `worker` | Timeouts, clean-up of old demos and photos. Exactly one |
| `postgres` | The database. Not reachable from the internet |
| `setup` | Runs on each start: creates database roles, then applies migrations, then exits |
| `reader` | Optional plate reading from photos. Without it the guard types the plate |

## 2. What you need

- A server running a current Ubuntu or Debian, with a public IPv4 address. Suggested minimum: 2 GB of memory (4 GB with the reader) and 20 GB of disk. These are estimates, not measurements. Building the images needs the most memory; add swap on a small machine.
- A domain name, or a subdomain.
- An x86-64 processor. The reader's large model has not been tried on ARM; on ARM set `WITH_AWIROS=0`.

## 3. Point your domain at the server

At your domain company, add an **A record**: name `demo` (or what you like), value the server's IPv4 address.

Do **not** add an AAAA (IPv6) record. With Docker's default network settings, IPv6 visitors can all appear to come from one address, and they would share one set of demo limits.

## 4. Prepare the server

```sh
ssh root@YOUR_SERVER_IP
apt-get update && apt-get -y upgrade
apt-get install -y git openssl ufw
```

Install Docker Engine and the Compose plugin by following Docker's own instructions: <https://docs.docker.com/engine/install/>.

Open only SSH and the web ports:

```sh
ufw allow OpenSSH
ufw allow 80/tcp
ufw allow 443
ufw enable
```

Docker publishes its ports around `ufw`. That is fine here because only Caddy publishes any. Also use your host's firewall if it offers one.

## 5. First run

```sh
git clone YOUR_REPOSITORY_ADDRESS gatebay
cd gatebay
sh deploy/scripts/make-env.sh
nano .env.production
```

In the editor set:

- `SITE_ADDRESS` to your name, for example `demo.yourname.dev`
- `APP_URL` to the same with `https://` in front
- `DEMO_CONTACT` to how people can ask you to take something down (optional, recommended)

The passwords were generated for you. Keep a copy of this file in a password manager: without `APP_SECRET`, stored photos cannot be read. To change it, put the old one in `APP_SECRET_PREVIOUS` first: photos and gate phones keep working, but active visitor passes and demo invitation links must be made again.

Start everything:

```sh
docker compose --env-file .env.production -f deploy/docker-compose.prod.yml up -d --build
```

With the plate reader (a much bigger download and build), add `--profile reader` after the compose file:

```sh
docker compose --env-file .env.production -f deploy/docker-compose.prod.yml --profile reader up -d --build
```

To avoid typing that each time, make a short name (add the line to `~/.bashrc` to keep it). Add `--profile reader` here if you use the reader.

```sh
alias gb='docker compose --env-file .env.production -f deploy/docker-compose.prod.yml'
```

## 6. Check that it works

```sh
gb ps
curl https://demo.yourname.dev/api/health
```

`gb ps` should show postgres, web, worker and caddy running (healthy). The health answer should say `"app":"ok","database":"ok","worker":"ok"`. `"reader":"down"` is normal without the reader. Then open `https://demo.yourname.dev/demo` in a browser and start a demo.

If the certificate does not appear: `gb logs caddy`. The usual causes are a DNS record that has not spread yet or port 80 being closed.

There are no default logins: visitors only get private demo sandboxes. `gb run --rm tools node --run admin:create -- EMAIL NAME` makes a platform admin for real buildings and prints a link that works once. Real accounts cannot finish signing in yet, because no real mailer exists to send the code.

## 7. Everyday commands

| Task | Command |
| --- | --- |
| See logs | `gb logs -f web worker` |
| Stop new demos at once | `gb run --rm tools node --run demo:pause -- on` |
| Allow demos again | `gb run --rm tools node --run demo:pause -- off` |
| Is it paused | `gb run --rm tools node --run demo:pause -- status` |
| Invitation link for someone | `gb run --rm tools node --run demo:invite -- 7` |
| Stop everything, keep data | `gb down` |

**Never** run `gb down -v` on the server: `-v` deletes the database, the photos and the certificates.

## 8. Updating

```sh
sh deploy/scripts/backup.sh
git log -1 --format=%H        # write this down: it is what you roll back to
git pull
gb up -d --build
gb ps
```

Migrations run by themselves before the new web app starts.

## 9. Automatic deploys

`.github/workflows/deploy.yml` can do section 8 for you: after CI passes on `main`, or when you press "Run workflow". It connects over SSH and runs `sh deploy/scripts/deploy.sh COMMIT`, which

1. refuses anything that is not a commit on `main`, a commit older than the running one, or a server with local changes,
2. takes a backup and moves to that exact commit,
3. starts it and waits up to about three minutes for web and worker to be healthy,
4. goes back to the previous commit if they are not, and marks the run as failed.

Only the newest commit on `main` is deployed; running an old CI run again deploys nothing. Build and container output stays on the server, in `deploy-logs/`, because the log on GitHub is public when the repository is.

It does not undo database changes: it prints the restore command instead, because restoring loses whatever was written since the backup.

It is off until you set it up. On GitHub, under Settings:

| Kind | Name | Value |
| --- | --- | --- |
| Environment | `production` | Add yourself as a required reviewer, and allow only the `main` branch |
| Secret in that environment | `DEPLOY_HOST`, `DEPLOY_USER` | The server's name or address, and the account to sign in as |
| Secret in that environment | `DEPLOY_SSH_KEY` | The private half of a key made only for this: `ssh-keygen -t ed25519 -f gatebay-deploy` |
| Secret in that environment | `DEPLOY_KNOWN_HOSTS` | The output of `ssh-keyscan YOUR_SERVER`, compared with the server's own key first |
| Variable in that environment | `DEPLOY_PATH` | The project folder on the server, for example `/root/gatebay` |
| Repository variable | `DEPLOY_ENABLED` | `true`. Anything else turns deploys off |

Do sections 4 to 6 by hand once first: the workflow updates a running server, it does not create one. If the repository is private, the server also needs a read-only deploy key to fetch it. Required reviewers on a private repository need a paid GitHub plan; without them every green commit on `main` is deployed.

## 10. Rolling back

If the update changed no files in `db/migrations`:

```sh
sh deploy/scripts/deploy.sh THE_COMMIT_YOU_WROTE_DOWN --rollback
```

If it did change the database, the old code may not work with the new tables. Go back to the old code and restore the backup you took before updating (next section). Anything created since then is lost.

### A migration failed

If a migration stops with an error, the database remembers it and refuses to start any version, old or new (`P3009` in `gb logs setup`). The web app that was running normally keeps running. The log names the migration. Check that none of its changes are in the database, then mark it as undone and start the old version:

```sh
gb run --rm setup node node_modules/prisma/build/index.js migrate resolve --rolled-back NAME_OF_THE_MIGRATION --config db/prisma.config.ts
gb up -d --build
```

If some of its changes are there, restore the backup instead.

## 11. Backups

```sh
sh deploy/scripts/backup.sh                                   # writes backups/gatebay-DATE.dump, keeps 14
sh deploy/scripts/restore-drill.sh                            # proves a backup restores, live data untouched
sh deploy/scripts/restore.sh backups/FILE.dump --yes          # ERASES the database and loads the backup
```

For a daily backup, run `crontab -e` and add (change the path):

```
17 3 * * * cd /root/gatebay && sh deploy/scripts/backup.sh >> backups/backup.log 2>&1
```

Backups on the same server are lost with the server. Copy them somewhere else, for example `scp root@YOUR_SERVER_IP:gatebay/backups/*.dump .` from your computer. A backup holds everything in the database, so keep it private. Stored photos are not backed up; in the demo they are samples that are deleted after a short time anyway.

## 12. Rehearsal on your own computer

With Docker running, make a separate settings file and change these lines:

```sh
sh deploy/scripts/make-env.sh .env.production.local
```

```
SITE_ADDRESS=gatebay.localhost
APP_URL=https://gatebay.localhost:8443
HTTP_PORT=8080
HTTPS_PORT=8443
```

```sh
docker compose -p gatebay-rehearsal --env-file .env.production.local -f deploy/docker-compose.prod.yml up -d --build
```

Open `https://gatebay.localhost:8443/demo`. The browser warns about the certificate because it was made by your own Caddy. Use `gatebay.localhost`, not `localhost`: the app tells browsers to insist on HTTPS for its name, which would get in the way of other things you develop on `localhost`. The offline mode of the guard screen does not start with this certificate; it needs a real one. Remove the rehearsal with the same command ending in `down -v`.

## 13. If you put a CDN in front

The app would then see the CDN's address for everyone. Set `CLIENT_IP_HEADER` to the header your CDN documents (for example `cf-connecting-ip`), and allow ports 80 and 443 only from the CDN's address ranges. Without that second step anyone can send the header themselves and dodge the limits. This setup has not been tested.

## 14. What is not covered

- No real email, SMS or WhatsApp: messages only appear in the demo outbox.
- No alerts. Point an uptime monitor at `/api/health` and alert on the words `"database":"down"` or `"worker":"stale"`, not only the status code.
- No automatic off-server backups, no point-in-time recovery, no encryption of the server's disk (ask your host).
- One server, one web process. A restart or update means a short outage.
- Container health checks report a problem but do not restart a container that is still running.
- The container scan in CI looks at the app image only, and only at problems that have a fix. The reader image, Postgres and Caddy are not scanned.
- The reader accepts photos only with `READER_SECRET`, which `make-env.sh` fills in. If your settings file is older, add it before you update, or the reader will not start. Still never publish its port.
- This is a portfolio demo. Do not put real people's or vehicles' data in it.
