# GateBay case study

## The problem

An office tower with ten companies has one gate and one guard. Each company has a few dozen registered vehicles, and visitors arrive all day. When a car the guard has never seen turns up, the guard phones someone, waits, and writes the answer on paper. Nobody can say afterwards who let what in, and one company's cars can fill bays another company pays for.

## Who it is for

Three people. The **guard** needs a yes, no or wait in two seconds, on a cheap tablet, sometimes with the network down. The **company admin** (an office manager) wants to approve a visitor from their phone without installing anything or learning a console. The **building manager** wants one place that shows who is inside, what was let in against a rule, and what needs a decision.

## What I built

A web app, a worker and a small plate-reader service on one PostgreSQL database. The guard types or photographs a plate and the server runs a fixed list of rules and answers allow, ask or deny. An "ask" sends the visited company a personal single-use link by email or text and an inbox entry. If nobody answers in time, it goes to the building manager. Everything is audited. A public demo gives every visitor their own invented building, so the whole loop can be tried in about a minute without an account.

## Three hard decisions

**1. Tenant isolation in the database, not in code.** Every tenant table has forced row level security keyed on a context the app sets per request. The web role is not the table owner and cannot bypass it; the few operations that must cross tenants (resolving a login, answering an approval link) are small security-definer functions. A test walks every table and checks that a second tenant sees nothing and cannot write. This turned a class of "forgot a WHERE clause" bugs into test failures, and it was the most useful decision when the demo mode arrived, because sandboxes are just more tenants.

**2. Approvals as one conditional update.** A request can be answered from a link, from the console, or by a timeout, all at once. Instead of locks and checks in code, every state change is a single `UPDATE ... WHERE status = <expected>`, and the loser gets a plain "already answered". A test races the console against the link and checks that exactly one wins. Opening a link only reads, so email scanners that preview links cannot approve anything.

**3. An offline guard app that cannot lie.** The tablet keeps a saved list of registered plates and queues entries when the network is down. The rules are re-evaluated on the server when the queue syncs, and the server, not the tablet, sets the "flagged" value. So going offline never lets a car in that the rules would refuse without leaving a visible flag.

## What did not go to plan

- The first plate-reading numbers were wrong. A bug in my synthetic image generator made the test images easier than they should have been. I withdrew those numbers, fixed the generator, and published the honest ones: easy and medium images 94.5 percent (bar met), hard images 40 percent (bar of 75 not met). The guard screen therefore always lets a person correct the plate.
- A review of the demo mode found that an expired sandbox session could be mistaken for a normal one in the minutes before cleanup, which would have dropped the sandbox restrictions. An automated review of my own fix caught it. The attack probes in Stage 6 also found that expected "forbidden" answers were coming back as server errors because a bundler loaded one error class twice.
- Hindi and Marathi text exists but no speaker has reviewed it, and the browser tests are not in continuous integration yet. Both are listed in the README.

## Numbers

631 database and unit tests, 19 browser tests including six attack probes and an accessibility scan (serious and critical violations fail it) of the guard, company and manager screens and the sign-in and demo pages, 409 requests per second with a 55 ms 95th percentile on one machine, a restore that reproduces every row count and every security policy. Plate reading: 94.5 percent on easy and medium synthetic images, 40 percent on hard ones.

## What I would do next

Host it (TLS, backups, alerts, an outside scan), put the browser tests in CI, move rate limits to the database so two instances can run, add a real email and text provider behind the existing adapters, get the Hindi and Marathi text reviewed, and try the guard screen with three real guards.

## Links

[README](../README.md) · [architecture](02-architecture.md) · [decision log](10-decision-log.md) · [threat model](05-security-and-threat-model.md) · [security review](security-review.md) · [plate accuracy](reader-accuracy.md) · [known issues](known-issues.md)
