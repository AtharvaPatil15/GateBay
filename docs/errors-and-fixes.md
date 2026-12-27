# Errors we hit while building GateBay, and how they were fixed

GateBay is a gate and parking access app. This file records what went wrong while building it. It covers build errors, test failures, security holes, design mistakes and mistakes made by the AI assistant that wrote much of the code.

Sources: the git history, the project documents in `docs/`, and the working session logs. Where the cause was not clear, this file says so.

A few words used below:

- **Commit**: one saved change in git. The short codes like `e95d2f3` are commit ids.
- **Migration**: a file that changes the database structure.
- **RLS (row level security)**: the database itself decides which rows each user may see.
- **Definer function**: a database function that runs with its owner's rights, so it can do one checked thing the caller cannot do directly.
- **CI**: the checks GitHub runs automatically after each push.
- **E2E test**: a test that drives the real app in a browser.

## Summary

- The hardest bugs were in **security** and **offline behaviour**, not in the screens.
- Many holes were found by a **second reviewer** after all tests had passed.
- Several failures appeared only in **CI or a production build**, not on the developer's computer.
- The assistant made real process mistakes. They are listed in section 6.
- Some problems are **still open**. They are listed near the end.

## The most instructive errors

| Error | Why it matters | Lesson |
|---|---|---|
| The one-time sign-in code could be guessed again and again | A second factor was weak | Limit the guesses, not only the passwords |
| The expired demo session was treated as a normal session | A fix opened a worse hole | Review the fix, not only the first code |
| Photo clean-up said "deleted" but the files stayed | Silent data retention failure | A delete that "succeeds" on a missing file can lie |
| Expected "403 forbidden" answers came back as "500 server error" | Unit tests passed, the real app was wrong | Test the running app too |
| Accuracy was measured on broken test images | The first numbers were meaningless | Check the test data before trusting a score |
| A commit was pushed while a test was failing | A process mistake | Read the test result before committing |
| A random test value matched a real one in CI | A "flaky" test with a real cause | Do not assume a random code is unused |

## 1. Build, tooling and migration errors

### Docker would not start
- **Seen:** Docker Desktop failed with a stale socket error, so the database could not run.
- **Why:** a leftover socket file (a file programs use to talk to each other). The assistant's own force-quits kept creating new stuck ones.
- **Fix:** stop Docker, rename the leftover folders together, start once and leave it alone.
- **Lesson:** restarting a stuck program again and again can make it worse.

### A migration failed on a fresh database (`P3018`)
- **Seen:** Prisma (the database tool) stopped while applying the first full schema.
- **Why:** the exact line was not confirmed from the logs.
- **Fix:** the local database was rebuilt after correcting the migration (`70b93fe`).

### The database tool rejected the schema (`P1012`)
- **Seen:** "A one-to-one relation must use unique fields".
- **Why:** Prisma read some valid database links differently from how PostgreSQL does.
- **Fix:** the two extra relation lines were removed by hand (ADR-014 in `docs/10-decision-log.md`).
- **Lesson:** generated code still needs checking.

### The package folder became corrupted
- **Seen:** every test file failed with `Cannot read properties of undefined (reading 'config')`.
- **Why:** probably a failed install with a wrong workspace flag, which left mixed copies of the test tool.
- **Fix:** a clean reinstall from the lock file (the file that pins exact versions).

### "Vitest failed to find the runner", again and again
- **Seen:** the test tool sometimes failed every file, then passed on the next run.
- **Why:** not found. This is stated honestly: it was worked around by running through `npm test` again.

### The one-command start could not find Next.js
- **Seen:** `Cannot find module '...\next\dist\bin\next'`.
- **Why:** the path pointed at the wrong folder.
- **Fix:** `d662063`.

### A database function failed on unknown plates
- **Seen:** `gate_facts` raised an error about an unassigned record variable.
- **Why:** the function read a result before anything had been put in it.
- **Fix:** a follow-up migration (`db/migrations/20261229000000_stage2_gate_facts_fix`).

### A backfill inserted nothing
- **Seen:** building counters were missing after a migration that should have created them.
- **Why:** RLS hid all rows from the migration role, so "copy from buildings" copied zero rows and reported no error.
- **Fix:** migration `20261231000000` uses a definer function (commit `6aa289a`, known issue 23).
- **Lesson:** security rules also apply to your own maintenance scripts.

### Demo mode migration and permission errors
- **Seen:** `return type mismatch in function declared to return record` in `demo_outbox`, and later `permission denied for table company_occupancy` when a visitor started a demo.
- **Why:** the function returned fewer columns than it declared. Separately, the function's owner lacked a permission it needed.
- **Fix:** the migration was corrected and a follow-up added (`20270102200000_demo_company_occupancy`, commit `32bdb9c`).

### A later migration was refused (`permission denied for schema public`, then `P3009`)
- **Why:** changing a function's owner needs a temporary `CREATE` right. After one failure, Prisma refuses further migrations until the failed one is cleared.
- **Fix:** grant the right temporarily, clear the failed attempt, run again (`266c407`).

### A Python script could not read the Hindi text file
- **Seen:** `UnicodeDecodeError: 'charmap' codec can't decode byte`.
- **Why:** Python on Windows used an old default text encoding.
- **Fix:** open the file as UTF-8.

## 2. Test failures that found real bugs

### A retried entry said "already inside"
- **Why:** if the network dropped and the phone sent the same entry again, the server did not recognise it.
- **Fix:** check the event id first and answer "duplicate" (`fdc7a9c`).
- **Lesson:** this is **idempotency**: sending the same request twice must be safe.

### An online entry crashed with a `not-null` error
- **Seen:** `null value in column "flagged"` and a 500 error, found by the 20-entry browser test.
- **Why:** an empty value reached a column that must have one.
- **Fix:** corrected before the guard screen was committed (`6aa289a`). The exact line changed was not confirmed.

### Expected errors returned 500
- **Seen:** a missing security token should give 403. It gave 500.
- **Why:** the build tool loaded the shared error class twice, so the check "is this our error?" (`instanceof`) failed.
- **Fix:** recognise the error by a marker property (`6c0269c`, ADR-020).
- **Found by:** browser attack tests, after 629 unit tests had passed.

### A test picked the wrong building
- **Why:** it took "the first building" in the database, which could be a leftover demo sandbox.
- **Fix:** select a non-sandbox building (`6c0269c`).

### A test expected the wrong number
- **Why:** shared test data already held two waiting requests. The code was right and the test was wrong.
- **Lesson:** a red test can mean a wrong test.

## 3. CI and GitHub failures

| Seen | Why | Fix |
|---|---|---|
| Push rejected: `refusing to allow an OAuth App to create or update workflow` | The login token lacked the `workflow` permission | The owner added the permission |
| `gitleaks` (secret scanner) flagged a test file | A made-up key in a test looked real | Allow that one file and value only (`e16fb28`) |
| Database does not exist (`3D000`) in CI | npm runs a "pre" step only for the exact script name, so the test database was never created | Add `pretest:coverage` (`e16fb28`, ADR-021) |
| One test failed only in CI | It assumed pass code `000000` was unused. In CI a real pass had it | Test a different way (`2ebe568`) |
| `ENOENT: .local/credentials.txt` in the browser-test job | The seed script did not run on Linux | Fixed in `bb9d006` |
| Many demo start timeouts in CI | The development server builds each page on first visit, too slow for a shared runner | Test a production build (`58ac28c`, ADR-022) |
| `strict mode violation ... resolved to 2 elements` | A test selector matched two result cards | Fixed during the same CI work |
| `DEMO_MODE=true in production needs TRUSTED_PROXY=true` | A new safety rule was added and CI did not set the value | Set it in CI (`843bc47`) |
| More demo timeouts after that | All CI visitors share one network address and hit the per-address limit | Raise the limit in CI only (`89f74d9`) |

**Lesson:** "it works on my computer" is not proof. CI is a clean, different computer.

## 4. Security holes found by reviews, and fixed

Two kinds of review were used: an automatic scan of each commit, and a separate AI reviewer at the end of each stage.

### Stages 0 and 1: foundation and sign-in
- **Database password had a public default and was open to the network.** Fixed by limiting it to this computer and requiring a password (`1d5a862`).
- **The web app could write identity and token rows directly**, so a bug could raise someone's access. Now only definer functions can (`9365027`).
- **The second sign-in step could be skipped** by switching building, or by using a guard device key with a powerful account (`e77b142`, `5171c5d`).
- **Parallel guesses slipped past the sign-in limit.** Attempts are now counted before the slow password check (`5171c5d`).
- **A faked address header dodged the limit.** It is trusted only behind a configured proxy, a server in front of the app (`041b3f3`).
- **The fix for that let one client lock everyone out, or reset another person's password allowance.** It took three rounds (`03657c1`, `7c3839b`, `0a18a23`). The reviews disagreed, and the trade-off was written down (known issue 15).
- **The one-time code could be guessed repeatedly. Audit log entries could be forged. A wrong invitation could not be cancelled. The development message page was open to the local network. Sign-in could reveal whether a guard password was right.** Fixed in `e95d2f3` and `92176aa`.

### Stage 2: the guard phone
- **Offline entries could be lost without a message**, because the phone ignored the server's answer for each one.
- **The phone's clock was trusted**, so entries could be backdated.
- **One bad item could block the whole offline queue.** Queued events could also be sent under the next guard's sign-in.
- Fixed in `24f9d88`.

### Stage 3: approvals and passes
- **The web app still had direct write access to approval requests.**
- **Pressing Cancel could hide an approval that had just arrived.**
- **Text length limits did not match the database**, causing 500 errors.
- Fixed in `fa047c9`.

### Stage 4: photos
- **A very large upload was read fully into memory before the size check** (`cafad84`).
- **The clean-up job marked photos as deleted while they stayed on disk.** The web app and the worker used different folders for the same relative path (`cde6e1f`).
- **The plate "correction" could turn a right reading into a different valid plate** (`cde6e1f`).

### Stages 5 and 6: the public demo
- **A demo visitor could invite real email addresses**, and learn which ones had accounts.
- **The per-address limit failed for IPv6** (the newer kind of network address).
- **The one-time entry check could be reused** by adding text to it.
- **An expired demo session was treated as a normal one**, which removed the demo restrictions.
- Fixed in `6c0269c` and `f6f9056`.
- **The clean-up back-off (wait before retrying) worked only in tests**, because the real worker did not pass it in (`93ef6eb`).
- **A package had a high-severity warning** (`mysql2`, not used by this app). Pinned to the patched version (`f6f9056`).

### After Stage 7: working through known issues
- **Pass codes, link lookups and new requests had no limit**, and the first version of the new limit could be beaten by parallel requests (`575dda3`, `266c407`).
- **The saved plate list was not wiped when a guard device was revoked** (`c1bcf80`, `174d3a3`, `ed56a31`). The first fix covered only one of several paths.
- **A public demo without a trusted proxy could be filled by one script.** Production now refuses to start like that (`c1bcf80`).

**Lessons:** passing tests did not mean secure. Fixes can open new holes. After fixing one path, search for the others.

## 5. Design and interface mistakes

The owner pointed out most of these.

| Owner's complaint | What was wrong | Fix |
|---|---|---|
| The designs looked like generic AI output | Cards inside cards, nothing stood out | A second design direction |
| A table was "breaking" | Columns and buttons were cut off in the design tool | Fixed widths, one screen at a time |
| The assistant kept using the design tool although results stayed weak | Wrong tool for the job | Build the page by hand in HTML: `docs/design/html/manager-overview.html` |
| A design checklist the owner asked for was not applied | The assistant followed it loosely and never checked the finished page | Run the check, then fix |
| A scroll bar at normal zoom | The page did not fit one screen | Merge table columns, use tooltips |
| No button to collapse the sidebar, then the button was hard to find | It was missing, then placed at the bottom | Add it beside the logo |
| The app did not look consistent | Screens drifted from the approved design | Shared layout and form styles (`fcd3b6d`) |

Also found by review: the "not an Indian plate" hint appeared while a correct plate was still being typed (`6ab0b35`), and a page still said approvals were "coming in the next release" after they existed (`6ab0b35`).

**Lesson:** look at the real screen, at several sizes, before saying it is done.

## 6. Mistakes by the AI assistant

- **Reformatted a planning document it was told not to change.** It restored the file.
- **Added "co-author" lines to commits that the owner did not want.** They were removed from five local commits, with a backup tag first.
- **Made a shared design project public when the owner had suggested a copy.** It was later set back to invited people only.
- **Swept an unrelated folder into a commit with `git add -A`** (which adds everything). It was caught and removed before the commit was final.
- **Did it again with a file** (`docs/12-acceptance-criteria.md`), and this one was pushed in `6ab0b35`. It was untracked afterwards (`2ebe568`). It is still in the git history.
- **Pushed with a failing test**, because the commit command was chained after the test run and did not depend on it passing. Fixed in `56c2df2`.
- **Marked a security control as "done" when it was missing** (a limit on approval links). The document was corrected, and the limit was added later (`575dda3`).
- **A security document claimed photos were served through a protected page.** No code reads photos back. A later review caught this.
- **Its own image generator cut off the last character** of long plates. Four accuracy results were withdrawn (`docs/reader-accuracy.md`).
- **Chose and tuned the reader on the same images it scored.** A separate "held-out" set, never used for tuning, now decides the result (`cde6e1f`).
- **Scripted text replacements sometimes did not match, or broke the code** (a missing bracket, a stray tag). Lint and type checks caught them.
- **Tried an action the tool's safety check refused** while creating the GitHub repository. The assistant continued with local work.

**Lessons:** add files by name, not all at once. Check what a commit contains. Never write "done" without evidence. An AI's work needs review like anyone's.

## 7. One target that was not met

The plate reader had a target set before testing: 90% correct on easy and medium images, 75% on hard ones. On the held-out set it scored **94.5%** (met) and **40.0%** (not met). Hard images hide characters behind glare and dirt. The target was not lowered. Typing the plate stays the main method. These are computer-made images, so real photos would likely do worse.

## Problems still open

This list reflects the documents when this file was written. The final hosting pass may close some of them; see the last section.

**Found by the acceptance check and exploratory testing** (`docs/12-acceptance-criteria.md`, `docs/qa/exploratory-findings.md`):
Four of these were fixed in the final hosting pass: the offline screen now says it cannot check the blocklist, a changed address can no longer show "Approved", the phone layout has its menu and sign-out, and refused forms name the problem and keep what was typed.

The acceptance check found 33 of 168 criteria failing at least partly, at that time.

**From `docs/known-issues.md` and `docs/security-review.md`:**
- Limits are held in memory: they reset on restart and only work with one web server.
- A stolen guard session cookie works from another browser until it expires or the device is revoked.
- Events saved on a revoked guard phone cannot be sent to the server.
- No platform administrator screen.
- Stored photos have no viewer and no key id, so changing the app secret makes old photos unreadable.
- Hindi and Marathi text has not been checked by a native speaker.
- The reader has not been tested on real photos, and licence details of its model files still need checking.
- No real email or SMS sending: the demo only records messages.
- Checks that need a live host (secure connection, outside security scan, backups, alerts) have not been done.
- No real first-time users have timed the main task.

## Errors from the final hosting pass

Errors met during the final hosting pass are added at the end of this file, under the heading below.

## Final hosting pass

This was the last round of work before hosting. Several helpers worked at the same time, each on its own files.

| Error | Why it happened | How it was fixed |
|---|---|---|
| Docker Desktop crashed on start: `rename ... sailor-ingest.sock ... The file cannot be accessed by the system` | The assistant started Docker from inside the Claude desktop app. That app gives its programs a private, redirected copy of `%LOCALAPPDATA%`, and Windows socket files there cannot be renamed or opened (error 1920). Proven with a small test: the same socket fails inside the app and works in a normal terminal | Start Docker from the Start menu or a normal terminal, never from inside the app. If the error stays, close Docker and rename `%LOCALAPPDATA%\Docker\run` so it makes a fresh one |
| The same commands to start Docker were repeated several times before looking for the cause | The assistant retried instead of diagnosing. The owner pointed this out | Read the log, then test the failing file operation on its own |
| 39 unit tests failed on a temporary database made while Docker was down | The temporary database used Indian time; the tests and the real database use UTC | Set the temporary database to UTC: all 692 tests passed. Keep the database time zone at UTC when hosting |
| `services/reader/requirements.txt` was empty, although the guide installs from it | It was committed empty when the plate reader was added, and nothing tested it | Filled with the versions the reader image uses |
| Offline, the guard screen dropped letters that are not Latin, so a look-alike letter became a different plate | The offline path cleaned the plate differently from the server | Both now use the same function and show the same error |
| A local database URL was refused (`ECONNREFUSED`) during helper checks | Docker was not running | Start Docker first, or say clearly that the check was not run |
| Lint rejected the database library in the two new deployment scripts | The project bans direct database access outside the database package | A written exception in those two files: they are operator scripts with no tenant |
| Test database backups landed in a folder git would have picked up | The new backup script did not protect its own folder | The script now writes a `.gitignore` inside `backups/` |
| The reader got 5 of the demo's 12 sample photos wrong | They were made before the "last character cut off" bug in the image generator was fixed, and were never made again. Nothing tested them with the real reader | Made again with the same plates: 12 of 12 are read. CI now runs this check |
| An automatic update to Python 3.15 passed every check but would have broken the plate reader | CI never built the reader image, and two of its packages do not exist for Python 3.15 | CI builds the image and reads photos with it when the reader changes. Dependabot no longer proposes that kind of update |

## Errors from the review rounds (27 December)

| Error | Why it happened | How it was fixed |
|---|---|---|
| A browser test failed now and then on the approval page | It left the page before the answer was saved, which cancelled it | Wait for the saved answer, not for a word on the screen |
| A late exit from an offline phone removed a car that had returned | Events were applied in the order they arrived, not the order they happened | The latest movement by its own time decides |
| A sign-in already under way survived a password reset | Code steps and sessions were not checked again against the current password | One database function creates sessions and checks the password is still current |
| The automatic update to the plate reader's Python version would have broken it while every check stayed green | The reader image was never built by the checks | The checks now build it and read photos with it |
