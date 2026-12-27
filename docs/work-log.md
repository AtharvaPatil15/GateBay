# GateBay: what I did and why

This file is for you, the owner. It says what was built, in what order, and the reason behind each choice. Read it before an interview. The errors met along the way are in [errors-and-fixes.md](errors-and-fixes.md). The steps to put it online are in [deployment.md](deployment.md).

"I" means the AI assistant that wrote the code with you.

## 1. What GateBay is

A gate and parking system for an office building shared by several companies.

- A guard types (or photographs) a number plate.
- The server answers **ALLOW**, **ASK** or **DENY**.
- For an unknown car, the company being visited is asked to approve it, by a single-use link or a web inbox.
- If nobody answers, the building manager is asked. After that the request expires.

All data in it is invented. No real email or SMS is ever sent.

## 2. The big choices and the reason for each

The full records are in [10-decision-log.md](10-decision-log.md). "ADR" means "architecture decision record": a short note of one decision.

| Choice | Why | What was rejected |
|---|---|---|
| A new project, not a copy of the earlier team project (ADR-001) | A clear ownership story and a clean history | Forking it, or copying parts of its code |
| One web app, one background worker, one photo reader (ADR-002) | One developer can run and explain it. Timers need a process that runs without visitors | Many small services; serverless only |
| Next.js, TypeScript, PostgreSQL, Prisma (ADR-003) | One language for screens and server; the database can enforce rules itself | Express plus React; Django; Rails |
| The database separates the companies, using **row level security** (ADR-004): a rule inside PostgreSQL that hides other tenants' rows | If one check is forgotten in the code, the database still refuses. This is the strongest thing to talk about in an interview | Checks only in the application; one database per company |
| Login kept in an httpOnly cookie on the server (ADR-010) | A script injected into the page cannot read it | Tokens in browser storage |
| Approval by single-use link plus web inbox (ADR-006) | A busy admin can answer without logging in. Opening the link changes nothing, so an email scanner cannot use it up | Login only; a link that acts on open |
| The guard phone works without signal (ADR-011) | Basements and gates have weak signal. Each event has its own id, so sending it twice does no harm | Online only |
| Photo reading is an aid, never the decision (ADR-007, ADR-018) | It reads easy photos well and hard ones badly (see section 4). The guard always confirms | Letting the camera decide |
| A private demo building for every visitor (ADR-008, ADR-019) | Visitors cannot spoil each other's demo | One shared demo; sign-up accounts |

## 3. What was built, stage by stage

| Stage | What | Why in that order |
|---|---|---|
| 0 | Repository, tooling, CI, and a small experiment proving row level security works with Prisma | The whole design rests on it. If it had failed, a fallback was already chosen |
| 1 | Database tables, roles, security rules, sign-in, people, vehicles | Everything else depends on who is who |
| 2 | The decision engine (ALLOW/ASK/DENY), the guard screen, offline queue, three languages, manager pages | The core job of the product. The engine has tests for every row of its decision table |
| 3 | Approval requests, visitor passes, escalation, expiry, messages (fake) | Builds on the gate: it is what "ASK" means |
| 4 | Photo upload, encrypted storage, plate reader | Optional aid, so it came after the typed path worked |
| 5 | Demo mode: private sandboxes, role switcher, outbox, tour | So a stranger can try it without an account |
| 6 | Hardening: strict content security policy, idle logout, health check, accessibility tests, security review | Before showing it to anyone |
| 7 | Launch work: README, case study, pictures, consistent design, CI that runs the browser tests | So a recruiter can understand it quickly |

After each stage another agent reviewed the work, and the findings were fixed before moving on.

### Two passes over the known problems

The list of known problems is [known-issues.md](known-issues.md). Two passes fixed or reduced most of the important ones (ADR-022 and ADR-023). Examples and reasons:

- **Limits on guessing** (pass codes, link lookups, new requests), so a script cannot try thousands of values.
- **A public demo refuses to start without a trusted proxy.** Without it all visitors look like one person, and one script could take every demo slot.
- **A pause switch** (`npm run demo:pause`), so you can stop new demos quickly if someone abuses it or costs rise. Only the database owner role can flip it, so a bug in the website cannot.
- **The guard phone deletes its saved plate list** as soon as the server rejects its login, so a lost or blocked phone keeps less data.

## 4. Things that are honestly weak

Say these before an interviewer finds them. It makes you more believable.

- Hard photos (night, glare, dirt) are read correctly only 40% of the time. The target was 75%. The target was not lowered ([reader-accuracy.md](reader-accuracy.md)).
- The rate limits live in the web program's memory. Run exactly **one** web instance.
- The Hindi and Marathi text has not been checked by a fluent speaker.
- Nobody outside the project has done a usability test.
- A full security scan with OWASP ZAP (a free scanning tool) has not been run.

## 5. The final hosting pass (26 December 2026)

Six helpers worked at once, each on its own files, so they could not overwrite each other. Then everything was tested together.

| Done | Why |
|---|---|
| The offline guard screen never says "Allowed", and says that the blocklist and approvals cannot be checked | A guard without signal could let a banned car in, believing it had been checked |
| A success message can no longer be faked by editing the address | Anyone could make an approval page say "Approved" when nothing was approved |
| Phone layout: a menu with sign-out, stacked tables, no sideways scrolling | A recruiter will likely open the demo on a phone |
| Forms keep what you typed and say what is wrong; you can edit vehicles and company names; times use the building's time zone | Small things that make it feel unfinished when missing |
| Old data is deleted on a schedule (gate events, visitor contacts, message text) | The plan promised it and nothing did it. Keeping less data is safer |
| Production setup: `deploy/` with HTTPS, automatic database setup, strong generated passwords, backups and a restore drill | So hosting is a few commands, not a day of guessing |
| MIT licence added | You said to do what I think is best. Delete `LICENSE` if you would rather not let others reuse the code |

### How it was checked

- 692 unit and database tests passed.
- 24 browser tests passed.
- The production setup was built and started on this computer. A full visitor journey (start demo, unknown car, approve by link, let in, manager page, phone width) passed over HTTPS.
- **Not checked:** the plate reader container was not built. Nothing was tried on a real server or domain.

## 6. What you do to put it online

1. Get a small Linux server and a domain name. Check the current prices yourself; I did not choose a provider or spend anything.
2. Follow [deployment.md](deployment.md) from section 3.
3. Set `DEMO_CONTACT` to a way people can reach you to report a problem.
4. Open `/api/health` and check that the database and worker say `ok`.

If something goes wrong: `npm run demo:pause -- on` (run through the `tools` service, see the guide) stops new demos.

**On this computer:** start Docker Desktop from the Start menu, never from inside the Claude app. See the first row under the final hosting pass in [errors-and-fixes.md](errors-and-fixes.md).

## 7. Not done

- QR code scanning for visitor passes (the guard types the six-digit code instead).
- Passes that cover several days.
- A platform administrator screen.
- OWASP ZAP scan, native-speaker check of Hindi and Marathi, usability test with real people.
- Documentation links in the demo appear once `DEMO_REPO_URL` is set. The repository has been public since 27 December.

## 8. After the reviews (27 December 2026)

An independent review session, a bug hunt and a design review went through the app. What changed, and why:

| Done | Why |
|---|---|
| Entries from an offline phone can no longer change who is inside | A late exit removed a car that had come back: the worst bug found |
| A gate phone's session belongs to one browser | A copied cookie was enough to use the gate from anywhere |
| Sign-in limits are kept in the database, and strangers cannot lock an owner out | Limits reset on restart and could lock someone out of their own account |
| A password reset also stops a sign-in already under way; reset links are never cancelled by strangers | Found by the review |
| Platform admin page and set-up command, photo viewer, longer passes, QR scanning | The acceptance list asked for them |
| Free hosting on Render and Neon | You asked for a free way to host it |
| Guard screen: offline and shared-phone bugs, several waiting requests, clearer decisions | The guard is who uses it under pressure |

Ideas for what next are in [feature-ideas.md](feature-ideas.md).
