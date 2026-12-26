# GateBay detailed test cases

## 01 Authentication/Sign-in

### AUTH-001 Building manager signs in with password and one-time code

**Priority:** High · **Requirement:** FR-1 · **Labels:** smoke, positive · **Status:** Draft

**Objective:** A privileged user gets a session only after both steps.

**Precondition:** Seeded dev stack running; manager account from .local/credentials.txt; dev server console visible.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Open /login | - | Sign-in form with Email, Password, Sign in, "Forgot password" and "Guard on a gate tablet" |
| 2 | Enter email and password, press Sign in | MANAGER account | Redirect to /login/code; no app page is reachable yet |
| 3 | Read the code from the dev console or /dev/outbox and submit it | 6-digit code | Redirect to /; manager navigation is shown |
| 4 | Open /account | - | Role "Building manager"; Second step "Done for this sign-in" |

### AUTH-002 Company admin signs in with one-time code

**Priority:** High · **Requirement:** FR-1 · **Labels:** smoke, positive · **Status:** Draft

**Objective:** Company admins also need the second step.

**Precondition:** Company A admin account.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Sign in with email and password | COMPANY_A_ADMIN | Code page shown |
| 2 | Submit the emailed code | code | Signed in; navigation has Gate log, Requests, Visitor passes, Vehicles, Inbox, Account only |

### AUTH-003 Guard signs in on a registered device without a code

**Priority:** High · **Requirement:** FR-1 · **Labels:** smoke, positive, guard · **Status:** Draft

**Objective:** Guards need the device key and no second step.

**Precondition:** Guard account and device key from .local/credentials.txt.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Open /login and expand "Guard on a gate tablet" | - | Device key field appears |
| 2 | Enter email, password and device key, press Sign in | GUARD + DEVICE_KEY | Signed in without a code; gate screen is reachable |

### AUTH-004 Guard cannot sign in without a device key

**Priority:** High · **Requirement:** FR-1 · **Labels:** negative, security, guard · **Status:** Draft

**Objective:** A stolen guard password is useless on an unregistered browser.

**Precondition:** Guard account.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Sign in with correct email and password and empty device key | GUARD | "Email or password is not right." (same text as a wrong password) |
| 2 | Check the session cookie | - | No gb_session cookie set |

### AUTH-005 Guard sign-in fails with a wrong or revoked device key

**Priority:** High · **Requirement:** FR-3 · **Labels:** negative, security, guard · **Status:** Draft

**Objective:** Only a live device of the guard's own building is accepted.

**Precondition:** One active and one revoked device.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Sign in with a random device key | key = abc123 | "Email or password is not right." |
| 2 | Sign in with the revoked device's key | revoked key | Same message, no session |

### AUTH-006 Privileged user cannot use the device path to skip the code

**Priority:** High · **Requirement:** FR-1 · **Labels:** negative, security · **Status:** Draft

**Objective:** A manager or admin who also holds a key never gets a session without the second step.

**Precondition:** Manager account and a valid device key.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Sign in with manager credentials plus the device key | MANAGER + DEVICE_KEY | Refused with the generic message; no session |

### AUTH-007 Wrong password and unknown email give the same answer

**Priority:** High · **Requirement:** FR-1 · **Labels:** negative · **Status:** Draft

**Objective:** Account existence is not revealed.

**Precondition:** -

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Sign in with a real email and wrong password | wrong password | "Email or password is not right." |
| 2 | Sign in with an email that has no account | nobody@example.com | Identical message and similar response time (within 100 ms over 10 tries) |

### AUTH-008 Empty and malformed sign-in fields

**Priority:** Normal · **Requirement:** FR-1 · **Labels:** negative, validation · **Status:** Draft

**Objective:** Bad input never reaches a server error.

**Precondition:** -

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Submit with empty fields | - | Browser blocks submit; required-field hint |
| 2 | Submit a malformed email after removing type=email in dev tools | "abc" | Generic invalid-credentials message, no 500 |
| 3 | Submit a 10 000 character password | 10k chars | Refused cleanly, no crash |

### AUTH-009 Lockout after 5 failed attempts for one email

**Priority:** High · **Requirement:** T4 · **Labels:** security, rate-limit · **Status:** Draft

**Objective:** Password guessing is throttled.

**Precondition:** Fresh server (limits are in memory).

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Fail sign-in 5 times | wrong password | Each shows the generic message |
| 2 | Try a 6th time with the CORRECT password | correct password | "Too many attempts. Wait a few minutes and try again." |
| 3 | Try another account | OTHER user | Not blocked |
| 4 | Wait 15 minutes and retry | correct password | Sign-in works |

### AUTH-010 A successful sign-in resets the per-email counter

**Priority:** Normal · **Requirement:** T4 · **Labels:** rate-limit · **Status:** Draft

**Objective:** Honest typos do not accumulate.

**Precondition:** Fresh server.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Fail 4 times then succeed | - | Signed in |
| 2 | Sign out and fail 4 more times, then succeed | - | Still not blocked |

### AUTH-011 Disabled or merely invited user cannot sign in

**Priority:** High · **Requirement:** FR-1 · **Labels:** negative, security · **Status:** Draft

**Objective:** Only ACTIVE users get sessions.

**Precondition:** A DISABLED user and an INVITED user.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Sign in as each | correct or any password | Generic invalid-credentials message |

## 01 Authentication/One-time code

### OTP-001 Wrong code is refused and the session is not created

**Priority:** High · **Requirement:** FR-1 · **Labels:** negative · **Status:** Draft

**Objective:** Code is verified server side.

**Precondition:** On /login/code after a correct password.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Submit a wrong 6-digit code | 000000 | "That code is not right." |
| 2 | Open /overview | - | Redirected to /login |

### OTP-002 Code locks after 5 wrong guesses

**Priority:** High · **Requirement:** T4 · **Labels:** security, boundary · **Status:** Draft

**Objective:** A code cannot be brute forced.

**Precondition:** On /login/code.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Submit 5 wrong codes | - | Errors each time |
| 2 | Submit the correct code | real code | "That code has expired. Sign in again to get a new one." |

### OTP-003 Code expires after 10 minutes and works once

**Priority:** High · **Requirement:** FR-1 · **Labels:** security, boundary · **Status:** Draft

**Objective:** Codes are short lived and single use.

**Precondition:** Code issued.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Wait 10 minutes 30 seconds and submit | real code | Refused as expired |
| 2 | Get a new code, sign in, sign out, replay the same code with the old challenge cookie | used code | Refused |

### OTP-004 Code field input handling

**Priority:** Normal · **Requirement:** FR-1 · **Labels:** validation · **Status:** Draft

**Objective:** Spaces tolerated, other junk refused.

**Precondition:** On /login/code.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Enter the code with spaces | "123 456" | Accepted if digits are right |
| 2 | Enter letters or 5 or 7 digits | "12ab56", "12345" | "That code is not right.", no server error |

### OTP-005 A stolen password does not allow unlimited codes

**Priority:** High · **Requirement:** T4 · **Labels:** security · **Status:** Draft

**Objective:** Challenge creation is capped per email even when the password is right.

**Precondition:** Fresh server.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Sign in with correct password 6 times without entering codes | - | 6th attempt: "Too many attempts..." |

## 01 Authentication/Sessions

### SES-001 Session cookie attributes

**Priority:** High · **Requirement:** T5 · **Labels:** security · **Status:** Draft

**Objective:** Cookie cannot be read by script or sent cross-site.

**Precondition:** Signed in; production build for the Secure flag.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Inspect gb_session in dev tools | - | HttpOnly, SameSite=Lax, Path=/, Secure in production, expiry about 12 h |

### SES-002 Sign out ends the session on the server

**Priority:** High · **Requirement:** FR-4 · **Labels:** smoke · **Status:** Draft

**Objective:** A copied cookie is useless after sign-out.

**Precondition:** Signed in; copy the gb_session value.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Press Sign out | - | Back to /login |
| 2 | Restore the copied cookie and open /account | old value | Redirected to /login |

### SES-003 List sessions and sign out one of them

**Priority:** High · **Requirement:** FR-4 · **Labels:** positive · **Status:** Draft

**Objective:** A user controls their own sessions.

**Precondition:** Same user signed in on two browsers.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Open /account in browser 1 | - | Two rows: "This browser" and "Another browser" with start and expiry times |
| 2 | Press Sign out on the other row | - | "Revoked." |
| 3 | Refresh browser 2 | - | Sent to /login |

### SES-004 Sign out everywhere else

**Priority:** Normal · **Requirement:** FR-4 · **Labels:** positive · **Status:** Draft

**Objective:** One action removes all other sessions.

**Precondition:** Three sessions.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Press "Sign out everywhere else" | - | Only "This browser" remains; other browsers are signed out |

### SES-005 A user cannot revoke another user's session

**Priority:** High · **Requirement:** T1 · **Labels:** security · **Status:** Draft

**Objective:** Session ids from others are ignored.

**Precondition:** Two users signed in.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | As user 1, edit the hidden "which" value to user 2's session id and submit | foreign id | Nothing changes; user 2 stays signed in |

### SES-006 Expired, revoked or tampered cookie is rejected

**Priority:** High · **Requirement:** T5 · **Labels:** security, negative · **Status:** Draft

**Objective:** Only a valid session works.

**Precondition:** -

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Set gb_session to random text | "x"*40 | /account redirects to /login, no 500 |
| 2 | Set expires_at of a session in the past in the database and reload | - | Redirected to /login |

### SES-007 Idle timeout for admin roles (doc 05 says 30 minutes)

**Priority:** Normal · **Requirement:** T5 · **Labels:** security, gap · **Status:** Draft

**Objective:** Verify the documented idle timeout.

**Precondition:** Manager signed in. NOTE: code uses a fixed 12 h lifetime, so this is expected to FAIL.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Leave the browser idle for 31 minutes, then open /overview | - | Expected per doc 05: asked to sign in again |

### SES-008 Signed-in user visiting /login is redirected

**Priority:** Normal · **Requirement:** FR-1 · **Labels:** positive · **Status:** Draft

**Objective:** No double sign-in.

**Precondition:** Signed in.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Open /login | - | Redirected to / |

## 01 Authentication/Invitations and password reset

### INV-001 Invite a guard and accept the invitation

**Priority:** High · **Requirement:** FR-1a · **Labels:** smoke, positive · **Status:** Draft

**Objective:** Onboarding works end to end.

**Precondition:** Manager signed in.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | People &gt; Invite a person, submit name, email, role Guard | New Guard, guard.new@example.com | "Invitation sent..."; row shows status Invited |
| 2 | Open the link from /dev/outbox | - | Set-password page |
| 3 | Enter the same strong password twice | 14+ characters | "Password set. You can sign in now." |
| 4 | Sign in with a device key | new account | Signed in; People shows Active |

### INV-002 Invite a company admin with a company

**Priority:** High · **Requirement:** FR-1a · **Labels:** positive · **Status:** Draft

**Objective:** Admin is bound to the chosen company.

**Precondition:** Manager signed in.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Invite with role Company admin and Company A | admin.new@example.com | Invited, Company column shows Company A |
| 2 | Accept and sign in with code | - | Sees only Company A data |

### INV-003 Invitation validation

**Priority:** Normal · **Requirement:** FR-1a · **Labels:** negative, validation, defect-suspect · **Status:** Draft

**Objective:** Incomplete invites are refused with a clear message.

**Precondition:** Manager signed in.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Invite a company admin with Company "None" | - | "Choose a company." |
| 2 | Invite with blank or 101-character name (bypass maxlength) | - | "Check the name and email address." |
| 3 | Invite an email that already has an account | existing email | Refused, no second row, and a message saying the address is in use. Code has no text for this error, so "Something went wrong" is expected today |

### INV-004 Invitation link is single use and expires in 7 days

**Priority:** High · **Requirement:** FR-1a · **Labels:** security, negative · **Status:** Draft

**Objective:** Old links cannot set a password.

**Precondition:** A pending invitation.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Accept it, then open the same link and submit again | - | "This link has expired or was already used." |
| 2 | For another invitation set its expiry to the past and submit | - | Same message |

### INV-005 Cancel a pending invitation

**Priority:** High · **Requirement:** FR-1a · **Labels:** security · **Status:** Draft

**Objective:** A cancelled invite cannot be used.

**Precondition:** Invited user.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Press "Cancel invite" | - | Status changes to Disabled |
| 2 | Open the old link and set a password | - | Refused; sign-in impossible |

### INV-006 Password rules on accept and reset

**Priority:** High · **Requirement:** FR-1a · **Labels:** boundary, validation · **Status:** Draft

**Objective:** Weak passwords are refused.

**Precondition:** Valid accept or reset link.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Enter 11 characters | - | "Choose a password of 12 to 128 characters that is not a common one." |
| 2 | Enter exactly 12 characters | - | Accepted |
| 3 | Enter 129 characters | - | Refused |
| 4 | Enter a common password | password1234 | Refused |
| 5 | Enter two different values | - | "The two passwords are different." |

### INV-007 Password equal to the email address is refused

**Priority:** Normal · **Requirement:** FR-1a · **Labels:** security, validation, defect-suspect · **Status:** Draft

**Objective:** The email is not accepted as its own password. Code review suggests this FAILS.

**Precondition:** Accept or reset link for an account whose email has 12 or more characters.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Set the password to the account's email address | same as email | Expected: refused. The service passes an empty email to the password check, so it appears to be accepted |

### RST-001 Password reset revokes all sessions

**Priority:** High · **Requirement:** FR-1a · **Labels:** positive · **Status:** Draft

**Objective:** Reset gives control back to the owner.

**Precondition:** User signed in on another browser.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Forgot password, submit the email | user email | "If that address has an account, a reset link is on its way." |
| 2 | Open the link from the outbox and set a new password | - | "Password set..." |
| 3 | Refresh the other browser | - | Signed out |
| 4 | Sign in with old then new password | - | Old fails, new works |

### RST-002 Reset does not reveal whether an account exists

**Priority:** High · **Requirement:** FR-1a · **Labels:** security · **Status:** Draft

**Objective:** Uniform response.

**Precondition:** -

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Request reset for an unknown address | ghost@example.com | Same message as a real one; nothing appears in the outbox |

### RST-003 Reset requests are capped

**Priority:** Normal · **Requirement:** T27 · **Labels:** security, rate-limit · **Status:** Draft

**Objective:** Mail flooding is prevented.

**Precondition:** Fresh server.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Request reset 8 times for one address | - | Same message each time; no more than 5 mails in the outbox |

### RST-004 Reset link expires after 1 hour and works once

**Priority:** High · **Requirement:** FR-1a · **Labels:** security, negative · **Status:** Draft

**Objective:** Short lived links.

**Precondition:** Reset link issued.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Use it twice | - | Second use: "This link has expired or was already used." |
| 2 | Use a link older than 1 hour | - | Same message |

## 02 Authorization and isolation/Role access

### RBAC-001 Signed-out visitors cannot open any app page

**Priority:** High · **Requirement:** FR-2 · **Labels:** smoke, security · **Status:** Draft

**Objective:** Every console page needs a session.

**Precondition:** Signed out.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Open /overview, /log, /vehicles, /vehicles/import, /companies, /people, /devices, /settings, /blocklist, /sync, /requests, /passes, /inbox, /account, /gate, /log/export | each URL | Redirect to /login (export: 403 "Not allowed"); no data in the response |

### RBAC-002 Company admin cannot open manager pages

**Priority:** High · **Requirement:** FR-2 · **Labels:** security · **Status:** Draft

**Objective:** Server enforces roles, not only the menu.

**Precondition:** Company admin signed in.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Type each URL: /overview, /companies, /people, /devices, /settings, /blocklist, /sync | - | Redirected to /account |

### RBAC-003 Guard cannot open console pages

**Priority:** High · **Requirement:** FR-2 · **Labels:** security, guard · **Status:** Draft

**Objective:** Guards see the gate only.

**Precondition:** Guard signed in.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Open /vehicles, /log, /requests, /passes, /overview | - | Redirected to /account |

### RBAC-004 Gate APIs refuse company admins and anonymous callers

**Priority:** High · **Requirement:** FR-2 · **Labels:** security, api · **Status:** Draft

**Objective:** API role check.

**Precondition:** Admin session and no session.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Call POST /api/gate/lookup without cookie | valid body | 401 unauthenticated |
| 2 | Call it with a company admin cookie and CSRF | valid body | 403 forbidden |

### RBAC-005 State-changing API calls need same origin and CSRF token

**Priority:** High · **Requirement:** T6 · **Labels:** security, csrf · **Status:** Draft

**Objective:** Cross-site requests fail.

**Precondition:** Guard session.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | POST /api/gate/events without x-csrf | - | 403 |
| 2 | With a wrong x-csrf | - | 403 |
| 3 | With Origin: https://evil.example | - | 403 |
| 4 | With correct Origin and token | - | 200 |

### RBAC-006 Server-action forms need the CSRF field

**Priority:** High · **Requirement:** T6 · **Labels:** security, csrf · **Status:** Draft

**Objective:** Forms are protected.

**Precondition:** Manager signed in.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Edit the hidden csrf input on Add company and submit | "bad" | Request refused; no company created |

### RBAC-007 Company admin sees only their own company's data

**Priority:** High · **Requirement:** T1 · **Labels:** security · **Status:** Draft

**Objective:** Tenant isolation in every console.

**Precondition:** Company A and Company B each have vehicles, passes, requests and log events.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | As Company A admin open Vehicles, Visitor passes, Requests, Gate log, Inbox | - | Only Company A rows; no Company B names, plates or counts |
| 2 | Search Vehicles for a Company B plate | B plate | "No vehicles match." |

### RBAC-008 Tampering with ids cannot change another company's records

**Priority:** High · **Requirement:** T1 · **Labels:** security · **Status:** Draft

**Objective:** Foreign ids behave as not found.

**Precondition:** Company A admin; know a Company B vehicle, pass and request id.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Replay Deactivate with the B vehicle id | - | Error "not found"; B vehicle unchanged |
| 2 | Replay Revoke pass with the B pass id | - | Not found; pass stays Active |
| 3 | Replay Approve with the B request id | - | Refused; request stays Waiting |

### RBAC-009 companyId supplied by a company admin is ignored

**Priority:** High · **Requirement:** T1 · **Labels:** security · **Status:** Draft

**Objective:** Admin always acts for their own company.

**Precondition:** Company A admin.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Add a vehicle while injecting companyId of Company B | tampered form | Vehicle is created under Company A |
| 2 | Same for CSV dry run and pass creation | - | Company A only |

### RBAC-010 Non-uuid ids never reach the database

**Priority:** High · **Requirement:** T1 · **Labels:** security, validation · **Status:** Draft

**Objective:** No 500 or leak on junk ids.

**Precondition:** Signed in.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Submit forms with id = "1 OR 1=1" | injection string | "That item was not found.", no stack trace |
| 2 | GET /api/requests/abc | - | 404 |

### RBAC-011 Row level security denies without context

**Priority:** High · **Requirement:** ADR-004 · **Labels:** security, database · **Status:** Draft

**Objective:** Database is the second layer.

**Precondition:** Database access as app_rw.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Select from vehicle, access_request, visitor_pass with no session variables | psql | Zero rows |
| 2 | Try UPDATE and DELETE on audit_log as app_rw and app_worker | psql | Permission denied |

### RBAC-012 Building isolation

**Priority:** High · **Requirement:** T19 · **Labels:** security · **Status:** Draft

**Objective:** Nothing crosses buildings.

**Precondition:** Second building created by a test fixture.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | With building 1 sessions try ids from building 2 (vehicle, gate, pass, request, device) | foreign ids | Not found or forbidden everywhere; counts unchanged |

## 03 Guard gate/Screen basics

### GATE-001 Gate screen loads with gates, counter and inside list

**Priority:** High · **Requirement:** FR-9 · **Labels:** smoke, guard · **Status:** Draft

**Objective:** Guard can start work.

**Precondition:** Guard signed in at 390x844.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Open /gate | - | Building name, guard name, Inside now "N of 120 bays", gate selector (Main gate, Basement ramp), plate box, Check, Clear, Read from a photo, Visitor pass section, Vehicles inside |

### GATE-002 Selected gate and language are remembered

**Priority:** Normal · **Requirement:** FR-9 · **Labels:** guard, usability · **Status:** Draft

**Objective:** Settings survive reload.

**Precondition:** Guard signed in.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Choose Basement ramp and Marathi, reload | - | Both still selected |
| 2 | Record an entry and open Gate log as manager | - | Gate column shows Basement ramp |

### GATE-003 Plate box behaviour

**Priority:** Normal · **Requirement:** FR-9 · **Labels:** guard, validation · **Status:** Draft

**Objective:** Input is upper-cased and limited.

**Precondition:** Gate screen.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Type lower case | mh12ab1234 | Shows MH12AB1234 |
| 2 | Type more than 20 characters | - | Input stops at 20 |
| 3 | Press Check with empty box | "" or spaces | "Enter a plate"; no request sent |
| 4 | Press Clear after a result | - | Plate, result and message are cleared |

### GATE-004 Plate normalisation accepts common separators

**Priority:** High · **Requirement:** FR-10 · **Labels:** boundary, validation · **Status:** Draft

**Objective:** One vehicle, many ways of typing.

**Precondition:** A registered plate REG-A, e.g. shown as XX 00 YY 0000.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Check with spaces, hyphens, dots, slashes and lower case | "xx-00 yy.0000" | All resolve to the same registered vehicle |
| 2 | Check with full-width characters | ＭＨ１２ | Folded to plain letters |

### GATE-005 Plate length and character boundaries

**Priority:** High · **Requirement:** FR-10 · **Labels:** boundary, negative · **Status:** Draft

**Objective:** Invalid plates are refused, never silently changed.

**Precondition:** Gate screen.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Check 5 characters | AB123 | "The plate is too short" |
| 2 | Check 6 characters | AB1234 | Decision shown |
| 3 | Check 12 characters | AB12CD345678 | Decision shown |
| 4 | Check 13 characters | AB12CD3456789 | "The plate is too long" |
| 5 | Check a Cyrillic look-alike or emoji | МH12AB1234 | "Use only letters and numbers" |
| 6 | Check only separators | "- - -" | "Enter a plate" |

## 03 Guard gate/Decision rules

### DEC-001 Registered vehicle under limits is allowed

**Priority:** High · **Requirement:** FR-10 · **Labels:** smoke, decision · **Status:** Draft

**Objective:** Happy path within 3 taps.

**Precondition:** REG-A active, company under limit, building not full.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Enter REG-A and press Check | REG-A | Green "Allowed", "Registered vehicle · &lt;company&gt;", Let in and Turn away |
| 2 | Press Let in | - | "Entry recorded"; counter +1; REG-A in Vehicles inside with time |
| 3 | Count taps after the plate is typed | - | At most 3 |

### DEC-002 Blocklisted plate is denied and logged automatically

**Priority:** High · **Requirement:** FR-10 · **Labels:** decision · **Status:** Draft

**Objective:** Blocklist overrides everything.

**Precondition:** Plate BLK on the blocklist, also registered to Company A.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Check BLK | BLK | Red "Refused", "This plate is on the blocklist", only Done |
| 2 | Open Gate log | - | A Denied row exists without any guard action |

### DEC-003 Blocklist beats approval and visitor pass

**Priority:** High · **Requirement:** FR-10 · **Labels:** decision, conflict · **Status:** Draft

**Objective:** Rule order.

**Precondition:** An APPROVED request for BLK and an active pass for BLK, then add BLK to the blocklist.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Check BLK | - | Refused |
| 2 | Check the pass code with BLK | - | Refused |
| 3 | Press Let in on the older approved card | - | Entry is not recorded; error shown |

### DEC-004 Approved request admits once

**Priority:** High · **Requirement:** FR-10,FR-18 · **Labels:** decision · **Status:** Draft

**Objective:** Approval is single use.

**Precondition:** Approved, unused request for UNK1.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Press Let in on the approved card | - | "Entry recorded"; request shows Used |
| 2 | Check UNK1 out, then check it again | - | "Not allowed in yet", Unknown vehicle; a new request is needed |

### DEC-005 Approval after its validity window is not honoured

**Priority:** High · **Requirement:** FR-18 · **Labels:** decision, boundary · **Status:** Draft

**Objective:** admit_until is enforced.

**Precondition:** Approved request with admit_until in the past (default window 3 h).

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Check the plate | - | ASK (unknown), not Approved request |
| 2 | Press Let in on a stale card left open on screen | - | "The approval is no longer valid" |

### DEC-006 Registered vehicle of a suspended company asks

**Priority:** High · **Requirement:** FR-10 · **Labels:** decision · **Status:** Draft

**Objective:** REG_INACTIVE.

**Precondition:** Company E suspended with vehicle REG-E.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Check REG-E | - | "Not allowed in yet" + "Registration is not active" |

### DEC-007 Deactivated vehicle asks

**Priority:** High · **Requirement:** FR-10 · **Labels:** decision · **Status:** Draft

**Objective:** REG_INACTIVE for inactive vehicle.

**Precondition:** A deactivated vehicle (and no other active registration of that plate).

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Check it | - | Not a plain Allowed; "Registration is not active" or Unknown vehicle per data; never green |

### DEC-008 Valid-until boundaries (India date)

**Priority:** High · **Requirement:** FR-10 · **Labels:** decision, boundary · **Status:** Draft

**Objective:** Expiry is inclusive.

**Precondition:** Three vehicles valid until yesterday, today and tomorrow (Asia/Kolkata).

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Check the yesterday one | - | "Registration has expired" |
| 2 | Check today's | - | Allowed |
| 3 | Check tomorrow's | - | Allowed |
| 4 | Repeat between 00:00 and 05:30 IST | - | Results follow the India date, not UTC |

### DEC-009 Company limit boundary in WARN mode

**Priority:** High · **Requirement:** FR-10,FR-8 · **Labels:** decision, boundary · **Status:** Draft

**Objective:** Usage limit-1, limit, limit+1.

**Precondition:** Settings "Let the vehicle in and flag it"; Company A bay limit 2; three vehicles outside.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Let in vehicle 1 (usage 0) | - | Allowed |
| 2 | Let in vehicle 2 (usage 1 = limit-1) | - | Allowed, not flagged |
| 3 | Check vehicle 3 (usage = limit) | - | Amber "Allowed, flagged", "company is over its bay limit" |
| 4 | Let it in and open the log | - | Flagged row; Overview lists over-limit |

### DEC-010 Company limit boundary in BLOCK mode

**Priority:** High · **Requirement:** FR-10 · **Labels:** decision, boundary · **Status:** Draft

**Objective:** Over limit asks.

**Precondition:** Settings "Ask the guard to stop it"; Company A limit 2 with 2 inside.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Check a third vehicle | - | "Not allowed in yet", "The company is over its bay limit" |
| 2 | Check one inside vehicle out, check the third again | - | Allowed |

### DEC-011 Company bay limit 0

**Priority:** Normal · **Requirement:** FR-10 · **Labels:** decision, boundary · **Status:** Draft

**Objective:** Zero means no bays.

**Precondition:** Company limit 0, WARN then BLOCK.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Check a registered vehicle in WARN | - | Allowed, flagged |
| 2 | In BLOCK | - | Not allowed in yet |

### DEC-012 Building total full

**Priority:** High · **Requirement:** FR-10 · **Labels:** decision, boundary · **Status:** Draft

**Objective:** Building cap applies to everyone who has no earlier human decision.

**Precondition:** Total bays 2 with 2 vehicles inside, company under limit.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | WARN: check a registered vehicle | - | Allowed, flagged |
| 2 | BLOCK: check a registered vehicle | - | Not allowed in yet |
| 3 | Either mode: check a pass holder and an approved request | - | Allowed, flagged (never blocked) |

### DEC-013 Total bays 0 means not checked

**Priority:** Normal · **Requirement:** FR-25 · **Labels:** decision, boundary · **Status:** Draft

**Objective:** Unset total.

**Precondition:** Total bays 0.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Admit more vehicles than before, BLOCK mode | - | Building total never blocks; screen shows no "of N bays" |

### DEC-014 Unknown vehicle requires approval

**Priority:** High · **Requirement:** FR-10 · **Labels:** decision · **Status:** Draft

**Objective:** REQUIRE_APPROVAL policy.

**Precondition:** Policy "Need approval from the company".

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Check UNK1 | MH12ZZ1234 (confirm it is unregistered) | "Not allowed in yet", "Unknown vehicle", company picker, purpose, Ask the company, Turn away |

### DEC-015 Unknown vehicle admitted and flagged by policy

**Priority:** High · **Requirement:** FR-10 · **Labels:** decision · **Status:** Draft

**Objective:** ADMIT_AND_FLAG.

**Precondition:** Policy "Let in and flag".

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Check UNK1 | - | "Allowed, flagged", "admitted by building policy" |
| 2 | With total full and BLOCK mode | - | Not allowed in yet |

### DEC-016 Valid pass beats company limit and vehicle expiry

**Priority:** High · **Requirement:** FR-10 · **Labels:** decision, conflict · **Status:** Draft

**Objective:** Visitors do not use company bays.

**Precondition:** Company over limit (BLOCK); pass for that company with plate of an expired vehicle.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Check the pass with that plate | - | "Allowed" Visitor pass |
| 2 | Let in and view Companies | - | Company "Inside now" unchanged; building total +1 |

## 03 Guard gate/Entry, exit and refusal

### ENT-001 Check out from the Vehicles inside list

**Priority:** High · **Requirement:** FR-12 · **Labels:** smoke, guard · **Status:** Draft

**Objective:** Exit is one tap.

**Precondition:** REG-A inside.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Press Check out on its row | - | "Exit recorded"; counter -1; row gone; log has Out / Exit |

### ENT-002 Checking an already-inside plate offers Check out

**Priority:** High · **Requirement:** FR-12 · **Labels:** guard · **Status:** Draft

**Objective:** No double entry.

**Precondition:** REG-A inside.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Check REG-A | - | "Already inside" with only Check out |

### ENT-003 Two phones let the same plate in

**Priority:** High · **Requirement:** FR-10a · **Labels:** concurrency · **Status:** Draft

**Objective:** One entry only.

**Precondition:** Two guard sessions, both showing Allowed for REG-A.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Press Let in on both | - | One "Entry recorded"; the other "This vehicle is already inside"; counter +1 only |

### ENT-004 Two gates race for the last bay

**Priority:** High · **Requirement:** FR-10a · **Labels:** concurrency, boundary · **Status:** Draft

**Objective:** Exactly one admitted.

**Precondition:** BLOCK mode, company with one free bay, two vehicles.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Send both Let in at the same moment (two browsers or two parallel API calls) | - | One accepted, one "The bay limit is reached"; inside = limit |

### ENT-005 Server ignores a forged flagged value and a false basis

**Priority:** High · **Requirement:** FR-10a · **Labels:** security, api · **Status:** Draft

**Objective:** The client cannot decide.

**Precondition:** Guard API session.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | POST /api/gate/events for an unknown plate under REQUIRE_APPROVAL, direction IN | extra flagged=false | status "ask"; nothing recorded |
| 2 | POST with a made-up requestId or passId | random uuid | Not accepted |
| 3 | POST an IN for a blocklisted plate | - | status "denied", Denied row |

### ENT-006 Repeating the same clientEventId records once

**Priority:** High · **Requirement:** FR-13 · **Labels:** api, reliability · **Status:** Draft

**Objective:** Idempotency.

**Precondition:** Guard API session.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | POST the same IN event twice | same uuid | First "accepted", second "duplicate"; one log row |
| 2 | POST the same OUT twice | - | Same behaviour |

### ENT-007 Turn away is recorded

**Priority:** High · **Requirement:** FR-11 · **Labels:** guard · **Status:** Draft

**Objective:** Refusals are auditable.

**Precondition:** Any ALLOW or ASK result.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Press Turn away | - | "Turned away, recorded"; log row Turned away / Guard turned it away; counter unchanged |

### ENT-008 Exit without entry

**Priority:** Normal · **Requirement:** FR-12 · **Labels:** negative, api · **Status:** Draft

**Objective:** Physical reality is recorded and reported.

**Precondition:** Plate not inside.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | POST an OUT event | - | accepted_flagged; Sync issues shows "Exit with no entry" |

### ENT-009 Invalid gate and malformed events

**Priority:** Normal · **Requirement:** FR-9 · **Labels:** negative, api · **Status:** Draft

**Objective:** Clean errors.

**Precondition:** Guard API session.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Unknown gateId | random uuid | status rejected_gate |
| 2 | direction "SIDE", bad uuid, missing plate | - | status "invalid" or 400, never 500 |
| 3 | Body larger than 200 KB | - | 413 |
| 4 | Non-JSON content type | - | 415 |

### ENT-010 Double tap protection

**Priority:** Normal · **Requirement:** FR-9 · **Labels:** guard, usability · **Status:** Draft

**Objective:** One action per tap.

**Precondition:** Allowed result on screen.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Tap Let in twice very quickly | - | Exactly one event; buttons disabled while busy |

### ENT-011 Manager can use the gate screen online

**Priority:** Normal · **Requirement:** FR-9 · **Labels:** guard · **Status:** Draft

**Objective:** Manager access to gate.

**Precondition:** Manager signed in.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Open /gate, check and let in a vehicle | - | Works; recorded against the user |

### ENT-012 Session ends while the gate screen is open

**Priority:** High · **Requirement:** FR-4 · **Labels:** negative, guard · **Status:** Draft

**Objective:** Guard is told, nothing silently lost.

**Precondition:** Gate screen open; revoke the session from another browser.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Press Check then Let in | - | "Your session ended. Sign in again" or "not allowed"; no event recorded |

### ENT-013 Sign out wipes the offline plate list

**Priority:** High · **Requirement:** FR-13 · **Labels:** guard, security · **Status:** Draft

**Objective:** No data left on a shared phone.

**Precondition:** Gate screen used once online.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Inspect IndexedDB gatebay-gate | - | Plate list stored encrypted (no readable plates or names) |
| 2 | Press Sign out and inspect again | - | Plate list and key removed; caches emptied |

## 04 Offline and sync/Offline use

### OFF-001 Offline banner and disabled photo

**Priority:** High · **Requirement:** FR-13,NFR-4 · **Labels:** smoke, offline · **Status:** Draft

**Objective:** Guard knows the state.

**Precondition:** Gate screen loaded online.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Switch network off (dev tools Offline) | - | "No connection. Entries are saved on this phone..."; Read from a photo disabled |

### OFF-002 Registered vehicle offline

**Priority:** High · **Requirement:** FR-13 · **Labels:** offline · **Status:** Draft

**Objective:** Last known decision is marked.

**Precondition:** Offline, cache loaded.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Check REG-A | - | Allowed with "Registered vehicle. Offline, this may be out of date." |

### OFF-003 Unknown vehicle offline

**Priority:** High · **Requirement:** FR-13 · **Labels:** offline · **Status:** Draft

**Objective:** Guard decides.

**Precondition:** Offline.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Check UNK1 | - | "Not in the saved list. Offline, you decide."; Let in and Turn away; no company request offered |

### OFF-004 Queued entries sync once and in order

**Priority:** High · **Requirement:** FR-13 · **Labels:** smoke, offline · **Status:** Draft

**Objective:** Core offline promise.

**Precondition:** Offline.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Let in 3 vehicles and check 1 out | - | "Saved on this phone, not sent yet"; banner "4 not synced" |
| 2 | Restore network | - | "All entries sent"; counter and log show 4 events in the original order with original times; no duplicates |

### OFF-005 Queue survives reload and server errors

**Priority:** High · **Requirement:** FR-13 · **Labels:** offline, reliability · **Status:** Draft

**Objective:** No loss.

**Precondition:** 2 queued events.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Stop the server, restore network, wait 60 s | - | Still "2 not synced" |
| 2 | Reload the page (service worker) | - | Screen loads; queue still 2 |
| 3 | Start the server | - | Sent exactly once |

### OFF-006 Events older than 72 hours are dropped and reported

**Priority:** High · **Requirement:** FR-13 · **Labels:** offline, boundary · **Status:** Draft

**Objective:** Age limit.

**Precondition:** Queued event with occurredAt 73 h ago (edit IndexedDB); another 71 h old.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Reconnect | - | 71 h one is saved; the old one is reported to the guard as not recorded; via API it returns rejected_old and appears in Sync issues |

### OFF-007 Future timestamps are rejected

**Priority:** High · **Requirement:** FR-13 · **Labels:** offline, boundary · **Status:** Draft

**Objective:** Wrong phone clock.

**Precondition:** API or edited queue.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Send an event 10 minutes in the future | - | rejected_future; guard told "The phone clock is wrong" |
| 2 | Send 4 minutes in the future | - | Accepted |

### OFF-008 Offline entry that breaks a rule is saved, flagged and listed

**Priority:** High · **Requirement:** FR-13 · **Labels:** offline, decision · **Status:** Draft

**Objective:** Car is physically inside.

**Precondition:** Offline; meanwhile manager blocklists plate X (or fills the company in BLOCK mode).

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Let X in offline, then reconnect | - | Recorded as Allowed, flagged; Sync issues "Admitted offline against a rule" |

### OFF-009 Duplicate entry from two phones

**Priority:** Normal · **Requirement:** FR-13 · **Labels:** offline · **Status:** Draft

**Objective:** Conflict visible to manager.

**Precondition:** Phone 1 offline.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Phone 2 lets X in online; phone 1 lets X in offline, then reconnects | - | One inside entry; Sync issues "Entry for a vehicle already inside"; phone 1 told it was not recorded |

### OFF-010 Events from a revoked device

**Priority:** High · **Requirement:** FR-3,FR-13 · **Labels:** offline, security, gap · **Status:** Draft

**Objective:** Quarantine requirement (known issue 21: not built, expected to FAIL).

**Precondition:** Phone with queued events; manager revokes the device.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Reconnect | - | Expected: events quarantined and listed as "From a revoked device". Actual today: rejected 401/403, kept on phone, manager sees nothing |

### OFF-011 Queue belongs to one guard and building

**Priority:** High · **Requirement:** FR-13 · **Labels:** offline, security · **Status:** Draft

**Objective:** Next user cannot send another's events.

**Precondition:** Guard 1 has queued events and signs out.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Guard 2 signs in on the same phone and reconnects | - | Queue is empty for guard 2; nothing sent under guard 2 |

### OFF-012 Offline inside-state for queued entries

**Priority:** Normal · **Requirement:** FR-13 · **Labels:** offline, gap · **Status:** Draft

**Objective:** Known issue 25.

**Precondition:** Offline.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Let REG-A in, then check REG-A again while still offline | - | Expected: "Already inside". Today: offers Let in again (expected FAIL) |

## 05 Guard language and usability/Localisation and accessibility

### I18N-001 Gate screen fully switches to Hindi and Marathi

**Priority:** High · **Requirement:** NFR-6 · **Labels:** i18n, guard · **Status:** Draft

**Objective:** No mixed language.

**Precondition:** Gate screen.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Select Hindi and run ALLOW, ASK, DENY, pass check, photo, offline and error paths | - | All labels, reasons and errors in Hindi; layout not broken |
| 2 | Repeat in Marathi | - | Same |

### I18N-002 Translation quality review

**Priority:** Normal · **Requirement:** NFR-6 · **Labels:** i18n · **Status:** Draft

**Objective:** Native speaker sign-off (known issues 22 and 29).

**Precondition:** Native reviewer.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Review every Hindi and Marathi string on gate, approval and pass pages | - | Meaning, tone and grammar approved or listed for change |

### A11Y-001 Automated axe scan of guard, approval, pass and sign-in pages

**Priority:** High · **Requirement:** NFR-5 · **Labels:** accessibility · **Status:** Draft

**Objective:** No critical violations.

**Precondition:** axe extension or axe-playwright.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Scan each page and each result state | - | 0 critical or serious violations |

### A11Y-002 Keyboard only completion

**Priority:** High · **Requirement:** NFR-5 · **Labels:** accessibility · **Status:** Draft

**Objective:** No mouse needed.

**Precondition:** Desktop.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Complete check and let in, and answer an approval link, using Tab, Enter and Space only | - | Visible focus on every control; logical order; all actions possible |

### A11Y-003 Touch target size and contrast

**Priority:** Normal · **Requirement:** NFR-5 · **Labels:** accessibility, guard · **Status:** Draft

**Objective:** One-handed phone use.

**Precondition:** 390x844 and 320 width.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Measure buttons and inputs | - | At least 44x44 px; no horizontal scroll; text contrast at least 4.5:1 in every result colour |

### A11Y-004 Screen reader announces results

**Priority:** Normal · **Requirement:** NFR-5 · **Labels:** accessibility · **Status:** Draft

**Objective:** State changes are spoken.

**Precondition:** NVDA or TalkBack.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Run a check, a failed check and a request answer | - | Result headline, error alert and new request status are announced |

### A11Y-005 Console is usable on a phone

**Priority:** High · **Requirement:** NFR-5 · **Labels:** responsive, accessibility, defect · **Status:** Draft

**Objective:** Company admins answer requests from a phone.

**Precondition:** Manager or company admin at 390x844 with one waiting request.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Open each console page | - | A menu reaches every page and Sign out is available |
| 2 | Open Requests | - | Plate, company, purpose, Approve and Decline are all visible without guessing |
| 3 | Open Gate log, People, Vehicles, Companies | - | No column silently disappears; every action can be reached |

### PWA-001 Install and cold start offline

**Priority:** Normal · **Requirement:** ADR-016 · **Labels:** pwa, guard · **Status:** Draft

**Objective:** App shell works offline.

**Precondition:** Android Chrome or desktop Chrome.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Install the app, open once online, close, go offline, reopen | - | Gate screen shell opens; offline banner; cached decisions work |

### PERF-001 Decision latency

**Priority:** Normal · **Requirement:** NFR-1 · **Labels:** performance · **Status:** Draft

**Objective:** p95 under 300 ms.

**Precondition:** Demo-like environment; k6 or 200 scripted lookups.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Measure POST /api/gate/lookup | 200 calls | p95 &lt; 300 ms, no errors |

## 06 Approval requests/Raising a request

### REQ-001 Guard raises a request for an unknown vehicle

**Priority:** High · **Requirement:** FR-14 · **Labels:** smoke, guard · **Status:** Draft

**Objective:** Request reaches the company.

**Precondition:** UNK1, REQUIRE_APPROVAL, worker running, Company A admin exists.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Check UNK1, pick Company A, enter purpose, press Ask the company | purpose "Delivery" | Card "Waiting for &lt;Company A&gt;" with Cancel the request |
| 2 | As Company A admin open Requests and Inbox | - | Request with plate, purpose, "Waiting"; one unread inbox item |
| 3 | Query the notification table for this request | channel EMAIL, body_rendered | One email with a personal link per company admin |

### REQ-002 Purpose field

**Priority:** Normal · **Requirement:** FR-14 · **Labels:** boundary, validation · **Status:** Draft

**Objective:** Optional, 80 characters.

**Precondition:** ASK result.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Send with empty purpose | - | Admin sees "None given" |
| 2 | Type 100 characters | - | Input stops at 80 |
| 3 | API call with 81 characters | - | 400 purpose_too_long |
| 4 | Purpose with HTML | &lt;img src=x onerror=alert(1)&gt; | Shown as plain text everywhere; no script runs |

### REQ-003 Request cannot be raised for suspended company, blocklisted or inside plate

**Priority:** High · **Requirement:** FR-14 · **Labels:** negative · **Status:** Draft

**Objective:** Server guards creation.

**Precondition:** API access.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Suspended company id | - | company_unavailable (not offered in the picker either) |
| 2 | Blocklisted plate | - | "blocklisted" |
| 3 | Plate already inside | - | "already_inside" |

### REQ-004 Duplicate open request is reused

**Priority:** Normal · **Requirement:** FR-14 · **Labels:** reliability · **Status:** Draft

**Objective:** No spam to the company.

**Precondition:** Open request for UNK1 and Company A.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Raise the same again | - | Same request returned; no new inbox or email |
| 2 | Two guards raise it at the same instant | parallel API | Ideally one created and one "duplicate"; today one may get an internal error (known issue 34) |

### REQ-005 Open request and other vehicles

**Priority:** Normal · **Requirement:** FR-17 · **Labels:** guard · **Status:** Draft

**Objective:** Guard can keep working.

**Precondition:** Request pending for UNK1.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Check and let in REG-A | - | Entry recorded; UNK1 card stays on screen |

### REQ-006 Reload with a pending request

**Priority:** Normal · **Requirement:** FR-17 · **Labels:** guard, gap · **Status:** Draft

**Objective:** Known issue 31.

**Precondition:** Request pending.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Reload the gate page | - | Expected: card restored. Today: forgotten (expected FAIL) |

## 06 Approval requests/Answering

### APR-001 Approve from the console and guard sees it in 5 seconds

**Priority:** High · **Requirement:** FR-16,FR-17 · **Labels:** smoke · **Status:** Draft

**Objective:** Core approval loop.

**Precondition:** Pending request; guard screen open.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Company admin presses Approve | - | "Approved. The guard sees it within seconds."; row moves to Recent with "Valid until" |
| 2 | Time the guard screen | - | Card turns green "Approved" within 5 s |
| 3 | Guard presses Let in | - | Entry recorded, reason Approved request; admin sees "Used" |

### APR-002 Decline

**Priority:** High · **Requirement:** FR-16 · **Labels:** smoke · **Status:** Draft

**Objective:** Declined flow.

**Precondition:** Pending request.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Admin presses Decline | - | "Declined."; guard sees "Declined by the company" with Turn away only |
| 2 | Guard presses Turn away | - | Recorded |

### APR-003 Approve through the emailed link without signing in

**Priority:** High · **Requirement:** FR-15 · **Labels:** smoke, token · **Status:** Draft

**Objective:** Link answer.

**Precondition:** Pending request; link from notification.body_rendered in the local database; signed-out browser.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Open the link | - | "A vehicle is at the gate", company, building, plate, purpose, Approve, Decline |
| 2 | Press Approve | - | "Approved. The guard can let the vehicle in..." ; guard card turns green |

### APR-004 Opening the link never changes state

**Priority:** High · **Requirement:** T22 · **Labels:** security, token · **Status:** Draft

**Objective:** Mail scanners are harmless.

**Precondition:** Pending request.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | GET the link 3 times (curl) and reload in browser | - | Request still Waiting; token still usable |
| 2 | Then press Approve | - | Works |

### APR-005 Link works once

**Priority:** High · **Requirement:** T2 · **Labels:** security, token · **Status:** Draft

**Objective:** Replay refused.

**Precondition:** A link already used.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Reopen it | - | "This link was already used."; no buttons |
| 2 | Replay the captured POST with the opposite decision | - | "already used"; decision unchanged |

### APR-006 Second admin after first answer

**Priority:** High · **Requirement:** T2 · **Labels:** security, token · **Status:** Draft

**Objective:** First answer wins.

**Precondition:** Company with two admins, one pending request.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Admin 1 approves; admin 2 opens own link | - | "This request was already approved." |

### APR-007 Simultaneous approve and decline

**Priority:** High · **Requirement:** FR-16 · **Labels:** concurrency · **Status:** Draft

**Objective:** Exactly one wins.

**Precondition:** Two sessions on the same pending request.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Submit Approve and Decline at the same moment | - | One success, one "That was already answered or has ended."; one audit row |

### APR-008 Invalid or tampered token

**Priority:** High · **Requirement:** T2 · **Labels:** security, token · **Status:** Draft

**Objective:** Nothing leaks.

**Precondition:** -

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Open /r/&lt;random&gt; and /r/short | 43 random chars | "This link is not valid."; no company or plate |
| 2 | Change one character of a real token | - | Same |

### APR-009 Expired request link

**Priority:** High · **Requirement:** FR-16 · **Labels:** boundary, token · **Status:** Draft

**Objective:** Too late answers are refused.

**Precondition:** Request past hard timeout (set 5 minutes), worker running.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Open the link | - | "This request ran out of time and is closed." or "This link has expired."; no buttons |
| 2 | POST a stored form | - | Refused |

### APR-010 Admin who lost the right cannot answer

**Priority:** High · **Requirement:** FR-16 · **Labels:** security · **Status:** Draft

**Objective:** Rights checked at answer time.

**Precondition:** Pending request; then disable that admin.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Use the disabled admin's link | - | "You can no longer answer for this company."; request unchanged |

### APR-011 A crafted ?done= parameter must not fake a result

**Priority:** Normal · **Requirement:** T2 · **Labels:** security, ui, defect-suspect · **Status:** Draft

**Objective:** URL text cannot claim an approval. Code review suggests this FAILS.

**Precondition:** Valid pending link.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Open /r/&lt;token&gt;?done=approved without pressing anything | - | Expected: normal page with buttons. Code currently shows the "Approved" success message although nothing was approved |

### APR-012 Token pages send no-referrer and no-store

**Priority:** High · **Requirement:** T23 · **Labels:** security, headers · **Status:** Draft

**Objective:** Token does not leak.

**Precondition:** -

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Inspect response headers of /r/* and /p/* | curl -I | Referrer-Policy: no-referrer; Cache-Control: no-store; X-Frame-Options: DENY |
| 2 | Search server logs for the token | - | Not present (excluding the dev outbox) |

### APR-013 Approval page in Hindi and Marathi

**Priority:** High · **Requirement:** NFR-6 · **Labels:** i18n, token · **Status:** Draft

**Objective:** Language switch keeps working.

**Precondition:** Valid link.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Choose Hindi, decline | - | Text and result in Hindi; state DECLINED |
| 2 | Repeat for Marathi | - | Same |
| 3 | ?lang=zz | - | Falls back to English |

## 06 Approval requests/Timeouts, cancel and revoke

### TMO-001 Unanswered request escalates to the manager

**Priority:** High · **Requirement:** FR-16 · **Labels:** smoke, worker · **Status:** Draft

**Objective:** Escalation.

**Precondition:** Settings escalate 1 min, expire 5 min; npm run worker.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Raise a request and wait 1 to 2 minutes | - | Guard: "No answer yet. The building manager has been told"; Requests: "Unanswered, manager told" |
| 2 | Query the notification table | template request.escalated | Manager email with own link |
| 3 | Company admin approves now | - | Still accepted |

### TMO-002 Hard timeout expires the request

**Priority:** High · **Requirement:** FR-16 · **Labels:** worker, boundary · **Status:** Draft

**Objective:** Expiry.

**Precondition:** Same settings.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Wait past 5 minutes | - | Guard: "No answer in time" with Turn away; Recent: Expired |
| 2 | Try to approve from a stale page | - | "already answered or has ended" |

### TMO-003 Answer after the deadline but before the worker runs

**Priority:** Normal · **Requirement:** FR-16 · **Labels:** boundary · **Status:** Draft

**Objective:** Database enforces the hard deadline.

**Precondition:** Worker stopped; hard deadline passed.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Approve from console | - | Refused |

### TMO-004 Guard cancels

**Priority:** High · **Requirement:** FR-16 · **Labels:** guard · **Status:** Draft

**Objective:** Cancel.

**Precondition:** Pending or escalated request.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Press Cancel the request | - | "Request cancelled"; admin sees "Cancelled by guard"; their link says the guard cancelled |

### TMO-005 Cancel just after approval

**Priority:** High · **Requirement:** FR-16 · **Labels:** concurrency · **Status:** Draft

**Objective:** Real state is shown.

**Precondition:** Approve in admin window, then immediately press Cancel on the guard phone before the next poll.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Press Cancel | - | Card shows Approved, not Cancelled |

### TMO-006 Manager revokes an unused approval

**Priority:** High · **Requirement:** FR-16 · **Labels:** manager · **Status:** Draft

**Objective:** Reversal.

**Precondition:** Approved unused request.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Manager presses Revoke | - | "Revoked."; guard card "Approval taken back"; check-in refused |

### TMO-007 Used approval cannot be revoked; admin cannot revoke

**Priority:** High · **Requirement:** FR-16 · **Labels:** negative · **Status:** Draft

**Objective:** Guard rails.

**Precondition:** A used approval and an unused one.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Look for Revoke on the used one | - | No button; replayed POST says already answered |
| 2 | As company admin replay revoke | - | Forbidden |

## 07 Notifications and inbox/Delivery

### NTF-001 Nothing is sent to real providers

**Priority:** High · **Requirement:** HANDOFF-6 · **Labels:** demo, security · **Status:** Draft

**Objective:** Safe demo.

**Precondition:** Default config, worker running.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Trigger a request and a pass with email and phone | - | notification rows become SUPPRESSED_DEMO; no outbound network connection |

### NTF-002 SMS waits for the configured delay

**Priority:** High · **Requirement:** FR-15,FR-30 · **Labels:** worker · **Status:** Draft

**Objective:** Channel order.

**Precondition:** SMS delay 2 min; recipient with phone.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Raise a request and inspect notifications | - | INBOX SENT at once; EMAIL sent on first worker pass; SMS queued and sent only after 2 minutes |

### NTF-003 Email hard failure brings SMS forward

**Priority:** High · **Requirement:** FR-30 · **Labels:** worker · **Status:** Draft

**Objective:** Fallback.

**Precondition:** Recipient address containing "bounce".

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Raise a request | - | EMAIL FAILED; SMS sent on the next pass without waiting |

### NTF-004 Messages for closed requests are cancelled

**Priority:** Normal · **Requirement:** FR-30 · **Labels:** worker · **Status:** Draft

**Objective:** No stale texts.

**Precondition:** SMS still queued.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Approve before the SMS delay ends | - | SMS row becomes CANCELLED |

### NTF-005 Two workers do not double send

**Priority:** Normal · **Requirement:** FR-29 · **Labels:** worker, concurrency · **Status:** Draft

**Objective:** SKIP LOCKED.

**Precondition:** Two worker processes.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Queue 50 messages | - | Each sent exactly once |

### NTF-006 Inbox mark as read

**Priority:** Normal · **Requirement:** FR-29 · **Labels:** positive · **Status:** Draft

**Objective:** Inbox works.

**Precondition:** Unread items.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Open Inbox, mark one read | - | It is shown as read; others unchanged; only own items listed |
| 2 | Replay mark-read with another user's notification id | - | No change |

## 08 Visitor passes/Create and manage

### PASS-001 Company admin creates a pass

**Priority:** High · **Requirement:** FR-19 · **Labels:** smoke · **Status:** Draft

**Objective:** Pass with link and code.

**Precondition:** Company A admin.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Visitor passes &gt; New pass, fill name and create | Visitor "Asha Rao" | "Pass for Asha Rao is ready." with 6-digit code and /p/ link; row Active, 0 of 1, Plate "Any" |

### PASS-002 Pass with plate, email and phone

**Priority:** Normal · **Requirement:** FR-19 · **Labels:** positive · **Status:** Draft

**Objective:** Delivery queued.

**Precondition:** -

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Create with plate and contacts | visitor@example.com | Plate formatted in the list; EMAIL and SMS rows queued with the link |

### PASS-003 Field limits

**Priority:** Normal · **Requirement:** FR-19 · **Labels:** boundary, validation · **Status:** Draft

**Objective:** Invalid passes refused.

**Precondition:** -

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Name 60 and 61 characters (bypass maxlength) | - | 60 accepted; 61 "Check the visitor name, the plate and the time window." |
| 2 | Entries 0, 1, 50, 51 | - | 1 and 50 accepted; 51 refused; 0 treated as 1 |
| 3 | Hours 1, 72, -1, 800 | - | 1 and 72 accepted; negative and over 31 days refused |
| 4 | Invalid email or 5-character plate | - | Clear error, nothing created |

### PASS-004 Existing pass is offered for the same visitor and overlapping time

**Priority:** Normal · **Requirement:** FR-22 · **Labels:** positive · **Status:** Draft

**Objective:** No duplicates.

**Precondition:** Active pass for "Asha Rao".

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Create again with "asha rao" | - | "A pass for Asha Rao already covers this time..."; no new row |
| 2 | Tick "Make a new pass even if one exists" | - | Second pass with a different code |

### PASS-005 Revoke a pass

**Priority:** High · **Requirement:** FR-21 · **Labels:** smoke · **Status:** Draft

**Objective:** Revoked pass is dead.

**Precondition:** Active pass.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Press Revoke | - | "Revoked."; status Revoked |
| 2 | Guard checks the old code | - | "No active pass with that code" |
| 3 | Open the visitor link | - | "Revoked by the company", no QR or code |

### PASS-006 Manager chooses the company; suspended company refused

**Priority:** Normal · **Requirement:** T1 · **Labels:** security · **Status:** Draft

**Objective:** Company control.

**Precondition:** Manager.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Create for Company B | - | Pass under B |
| 2 | Create for suspended Company E | - | "That company is not available." |

## 08 Visitor passes/At the gate and visitor page

### PASS-101 Check in with the six-digit code

**Priority:** High · **Requirement:** FR-9,FR-20 · **Labels:** smoke, guard · **Status:** Draft

**Objective:** Pass admits.

**Precondition:** Active unbound pass; plate VIS1.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Type the plate, then the code, press Check pass | VIS1 + code | "Allowed", "Visitor pass" |
| 2 | Press Let in | - | Recorded; pass 1 of 1, Used up |

### PASS-102 Plate-less pass binds to the first plate

**Priority:** High · **Requirement:** FR-20 · **Labels:** decision · **Status:** Draft

**Objective:** Binding.

**Precondition:** Pass with 3 entries, no plate.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Admit VIS1 with it | - | Pass now shows plate VIS1 |
| 2 | Try the code with VIS2 | - | Not admitted by the pass |

### PASS-103 Pass for a specific plate rejects other plates

**Priority:** High · **Requirement:** FR-20 · **Labels:** decision, negative · **Status:** Draft

**Objective:** Plate match.

**Precondition:** Pass for VIS1.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Check code with VIS2 | - | Result is not "Visitor pass" (ASK unknown) |

### PASS-104 Time window

**Priority:** High · **Requirement:** FR-20 · **Labels:** boundary · **Status:** Draft

**Objective:** Inside window only.

**Precondition:** Passes not yet valid, expiring, and expired.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Check before valid_from | - | Not admitted |
| 2 | Check just before valid_to | - | Admitted |
| 3 | Check at or after valid_to | - | Not admitted |

### PASS-105 Entry count

**Priority:** High · **Requirement:** FR-21 · **Labels:** boundary · **Status:** Draft

**Objective:** Entries limit.

**Precondition:** Pass with 2 entries, plate VIS1.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | In, out, in, out, then check again | - | Two admissions, third refused; status Used up |

### PASS-106 Wrong code and missing plate

**Priority:** High · **Requirement:** FR-20 · **Labels:** negative, guard · **Status:** Draft

**Objective:** Clean errors.

**Precondition:** -

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Enter 5 digits | - | Check pass button disabled |
| 2 | Enter a wrong 6-digit code | 000000 | "No active pass with that code" |
| 3 | Enter a code with no plate typed | - | "Enter a plate" |

### PASS-107 Pass-code guessing is limited

**Priority:** High · **Requirement:** T27 · **Labels:** security, rate-limit, gap · **Status:** Draft

**Objective:** Known issue 33, expected to FAIL.

**Precondition:** Guard API session.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Send 500 random codes | script | Expected: throttled with 429. Today: no limit |

### PASS-108 Code of another building does not resolve

**Priority:** High · **Requirement:** T1 · **Labels:** security · **Status:** Draft

**Objective:** Scoped codes.

**Precondition:** Two buildings.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Use building 2 code at building 1 | - | "No active pass with that code" |

### PASS-109 Pass of a company suspended after issue

**Priority:** Normal · **Requirement:** FR-20 · **Labels:** decision · **Status:** Draft

**Objective:** Suspension applies.

**Precondition:** Active pass; suspend its company.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Check it | - | Not admitted |

### PASS-201 Visitor pass page

**Priority:** High · **Requirement:** FR-20,DEMO-9 · **Labels:** smoke · **Status:** Draft

**Objective:** What the visitor sees.

**Precondition:** Active pass link, signed out.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Open /p/&lt;token&gt; | - | Name, company at building, "Active", QR, 6-digit code matching the console, vehicle, validity in India time, entries used; no other people's data |
| 2 | Scan the QR | phone camera | Contains the token only |

### PASS-202 Pass page states

**Priority:** Normal · **Requirement:** FR-20 · **Labels:** negative · **Status:** Draft

**Objective:** Right status, no code when unusable.

**Precondition:** Future, used, expired, revoked passes and a random token.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Open each | - | "Not valid yet", "All entries used", "Expired", "Revoked by the company", "This link is not valid."; no QR or code in any of them |

### PASS-203 Pass page languages

**Priority:** Normal · **Requirement:** NFR-6 · **Labels:** i18n · **Status:** Draft

**Objective:** hi and mr.

**Precondition:** Active pass.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Switch language | - | Labels and dates localised |

## 09 Vehicles/Registry

### VEH-001 Company admin adds a vehicle

**Priority:** High · **Requirement:** FR-5 · **Labels:** smoke · **Status:** Draft

**Objective:** Vehicle is usable at the gate.

**Precondition:** Company A admin.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Vehicles &gt; Add a vehicle, fill and submit | new plate, owner, Car | "Added."; row shown formatted; count +1 |
| 2 | Guard checks the plate | - | Allowed, Company A |

### VEH-002 Manager adds a vehicle for a chosen company

**Priority:** Normal · **Requirement:** FR-5 · **Labels:** positive · **Status:** Draft

**Objective:** Company selector.

**Precondition:** Manager.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Add without choosing a company | - | Browser blocks submit |
| 2 | Choose Company B and add | - | Listed under B |

### VEH-003 A plate can be active in only one company

**Priority:** High · **Requirement:** FR-7 · **Labels:** negative · **Status:** Draft

**Objective:** Uniqueness.

**Precondition:** Plate active in Company B.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Company A admin adds it | - | "This plate is already registered in the building." without naming the company |
| 2 | Deactivate it in B, then add in A | - | Allowed |
| 3 | Reactivate the B one | - | Refused (plate in use) |

### VEH-004 Field validation

**Priority:** Normal · **Requirement:** FR-5 · **Labels:** validation, boundary · **Status:** Draft

**Objective:** Bad vehicles refused.

**Precondition:** -

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Plate too short or with symbols | AB1, AB#12345 | Matching plate message |
| 2 | Owner 80 and 81 characters | - | 80 accepted, 81 "Check the vehicle details." |
| 3 | Valid until impossible date via tampering | 2026-02-31 | "Check the vehicle details." |
| 4 | Owner starting with = or &lt;script&gt; | - | Stored and shown as text |

### VEH-005 Deactivate and reactivate

**Priority:** High · **Requirement:** FR-5 · **Labels:** smoke · **Status:** Draft

**Objective:** Lifecycle.

**Precondition:** Active vehicle.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Press Deactivate | - | Disappears from the active list |
| 2 | Tick Show inactive and Search | - | Listed with Reactivate |
| 3 | Guard checks it | - | Not allowed as registered |
| 4 | Reactivate | - | Allowed again |

### VEH-006 Search

**Priority:** Normal · **Requirement:** FR-5 · **Labels:** positive · **Status:** Draft

**Objective:** Plate or owner.

**Precondition:** Several vehicles.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Search part of a plate with spaces | "12 AB" | Matching plates |
| 2 | Search part of an owner name in any case | - | Matching rows |
| 3 | Search nonsense or % _ characters | %% | "No vehicles match.", no error |

### VEH-007 Paging

**Priority:** Normal · **Requirement:** - · **Labels:** boundary · **Status:** Draft

**Objective:** 50 per page.

**Precondition:** 51+ vehicles.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Open Vehicles | - | 50 rows, "Page 1 of 2", Next |
| 2 | Open ?page=999999999, ?page=-1, ?page=abc | - | Empty or first page, no error |

### VEH-008 Suspended company admin cannot add or import

**Priority:** High · **Requirement:** FR-5 · **Labels:** security · **Status:** Draft

**Objective:** Known issue 19 rule.

**Precondition:** Company E admin.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Add a vehicle | - | "This company is suspended. Ask the building manager." |
| 2 | CSV check | - | Refused with a meaningful message |
| 3 | Manager adds for Company E | - | Allowed |

## 09 Vehicles/CSV import

### CSV-001 Dry run then commit

**Priority:** High · **Requirement:** FR-6 · **Labels:** smoke · **Status:** Draft

**Objective:** Nothing saved before confirm.

**Precondition:** Company A admin.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Paste 3 valid rows and Check the file | plate,owner,type,valid_until header + rows | "3 ready, 0 rejected"; vehicle count unchanged |
| 2 | Press Import 3 vehicles | - | "Imported 3 vehicles. 0 skipped"; all listed |

### CSV-002 File upload variants

**Priority:** Normal · **Requirement:** FR-6 · **Labels:** positive · **Status:** Draft

**Objective:** Real files parse.

**Precondition:** Files: UTF-8 BOM, CRLF, quoted commas, extra columns, reordered columns, blank lines.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Check each | - | Parsed correctly |

### CSV-003 Rejected rows are listed with reasons

**Priority:** High · **Requirement:** FR-6 · **Labels:** negative, validation · **Status:** Draft

**Objective:** User can fix the file.

**Precondition:** -

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Include short plate, bad characters, duplicate in file, 81-char owner, type "truck", date 31/12/2026, already registered plate | mixed rows | Each listed with line number and its reason; valid rows counted as ready |

### CSV-004 Missing plate column or unreadable file

**Priority:** Normal · **Requirement:** FR-6 · **Labels:** negative, defect-suspect · **Status:** Draft

**Objective:** Clear error. Code review suggests a generic message is shown.

**Precondition:** -

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Check a file with no "plate" header | owner,type | Expected: message naming the missing plate column. Code maps csv_missing_plate_column and csv_unreadable to "Something went wrong." |
| 2 | Check a file with an unterminated quote | "abc | Expected: "file could not be read" |

### CSV-005 Size and row limits

**Priority:** Normal · **Requirement:** FR-6 · **Labels:** boundary · **Status:** Draft

**Objective:** 2000 rows, 1 MB.

**Precondition:** Generated files.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | 2000 data rows | - | Accepted |
| 2 | 2001 data rows | - | "That file has more than 2000 rows." |
| 3 | File just over 1,000,000 bytes | - | "That file is larger than 1 MB." |

### CSV-006 A check can be committed only once and only for 60 minutes

**Priority:** High · **Requirement:** FR-6 · **Labels:** reliability, security · **Status:** Draft

**Objective:** No replay.

**Precondition:** Completed dry run.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Double click Import | - | Imported once |
| 2 | Replay the commit with the same importId | - | "This check has expired or was already applied..." |
| 3 | Commit after 61 minutes | - | Same message |
| 4 | Commit another company's importId | - | Refused |

### CSV-007 Plate taken between check and commit

**Priority:** Normal · **Requirement:** FR-7 · **Labels:** concurrency · **Status:** Draft

**Objective:** Skips counted.

**Precondition:** Dry run done.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Register one of the plates elsewhere, then Import | - | "N-1 imported. 1 skipped" |

### CSV-008 Empty input and header only

**Priority:** Normal · **Requirement:** FR-6 · **Labels:** validation · **Status:** Draft

**Objective:** No crash.

**Precondition:** -

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Check with nothing pasted and no file | - | Error, nothing saved |
| 2 | Header only | - | "0 ready"; Import button disabled |

## 10 Companies and people/Companies

### COMP-001 Add a company

**Priority:** High · **Requirement:** FR-1b · **Labels:** smoke · **Status:** Draft

**Objective:** New tenant.

**Precondition:** Manager.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Companies &gt; Add a company | name "Qa Labs", limit 5 | "Added."; row with 0 vehicles, 0 inside; appears in gate company picker |

### COMP-002 Company field limits

**Priority:** Normal · **Requirement:** FR-1b,FR-8 · **Labels:** validation, boundary · **Status:** Draft

**Objective:** Bay limit 0 to 100000.

**Precondition:** -

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Limit -1, 1.5, 100001 (bypass input) | - | "Check the company name and bay limit." |
| 2 | Limit 0 and 100000 | - | Saved |
| 3 | Name blank, spaces, 81 characters | - | Refused |
| 4 | Duplicate name | existing | Record the behaviour; expect refusal or clear distinction |

### COMP-003 Change a bay limit below current usage

**Priority:** High · **Requirement:** FR-8 · **Labels:** positive · **Status:** Draft

**Objective:** Existing vehicles stay.

**Precondition:** 3 inside, limit 5.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Set limit 2 and Save | - | "Saved."; Overview shows "Over bay limit, 3 on 2"; next entry follows quota mode |

### COMP-004 Suspend and reactivate a company

**Priority:** High · **Requirement:** FR-1b · **Labels:** smoke · **Status:** Draft

**Objective:** Effects of suspension.

**Precondition:** Company with vehicles, a pass and an admin.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Set Suspended | - | Gate: registration not active; pass not admitted; not in request picker; admin cannot add vehicles or passes |
| 2 | Set Active | - | All restored |

### COMP-005 Counts are correct

**Priority:** Normal · **Requirement:** FR-8 · **Labels:** manager · **Status:** Draft

**Objective:** Vehicles and inside columns.

**Precondition:** Known data.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Compare with Vehicles list and gate log | - | Numbers match; visitors not counted against a company |

## 10 Companies and people/People and devices

### PPL-001 Disable and enable a person

**Priority:** High · **Requirement:** FR-1b · **Labels:** smoke · **Status:** Draft

**Objective:** Access removed at once.

**Precondition:** Target user signed in.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Manager presses Disable | - | "Person disabled. Their sessions stop working."; target's next click goes to /login; sign-in fails |
| 2 | Press Enable | - | Sign-in works again |

### PPL-002 Manager cannot disable themself or escalate roles

**Priority:** High · **Requirement:** FR-1b · **Labels:** security · **Status:** Draft

**Objective:** Guard rails.

**Precondition:** Manager.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Check own row | - | No action button |
| 2 | Replay the status form with own userId | - | Refused |
| 3 | Replay invite with role platform_admin | - | "Check the name and email address." or refused |

### DEV-001 Register a device

**Priority:** High · **Requirement:** FR-3 · **Labels:** smoke · **Status:** Draft

**Objective:** Key shown once.

**Precondition:** Manager.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Devices &gt; Register a device | "QA phone" | Key displayed; row Active |
| 2 | Reload the page | - | Key is not shown again |
| 3 | Sign a guard in with the key | - | Works |

### DEV-002 Revoke a device

**Priority:** High · **Requirement:** FR-3 · **Labels:** security · **Status:** Draft

**Objective:** Signed out within 1 minute.

**Precondition:** Guard signed in on the device.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Manager presses Revoke | - | "Revoked."; status Revoked, no button |
| 2 | Guard presses Check within 60 s and after | - | Request rejected; sign-in required; old key cannot sign in |

### DEV-003 Device label limits

**Priority:** Normal · **Requirement:** FR-3 · **Labels:** validation · **Status:** Draft

**Objective:** 1 to 60.

**Precondition:** -

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Empty, spaces, 61 characters | - | "Enter a device name of 1 to 60 characters." |

## 11 Building console/Overview

### OVR-001 KPIs match reality

**Priority:** High · **Requirement:** FR-23 · **Labels:** smoke, manager · **Status:** Draft

**Objective:** Live view.

**Precondition:** Known number inside, flagged events, waiting requests, sync issues.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Open /overview | - | Inside now, Flagged last 24 h, Waiting requests, Sync issues all match the database; bay ticks per company |

### OVR-002 Waiting requests card text is current

**Priority:** Normal · **Requirement:** FR-23 · **Labels:** ui, defect-suspect · **Status:** Draft

**Objective:** No stale copy. Code review suggests FAIL.

**Precondition:** Manager.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Read the card caption | - | Expected: describes requests. Code shows "approvals arrive in the next release" |

### OVR-003 Overstay after 12 hours

**Priority:** High · **Requirement:** FR-23 · **Labels:** boundary · **Status:** Draft

**Objective:** Needs attention.

**Precondition:** Vehicles inside 11 h 59 m and 12 h 1 m (adjust since in DB).

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Open overview | - | Only the older one listed "Overstay, 12 h 1 min" |

### OVR-004 Needs attention list and empty states

**Priority:** Normal · **Requirement:** FR-23 · **Labels:** positive · **Status:** Draft

**Objective:** All sources shown.

**Precondition:** Over-limit company, sync issues.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Open overview, press Review | - | Rows for each; Review goes to /sync |
| 2 | With nothing wrong | - | "Nothing needs attention."; "No gate activity yet." on a new building |

### OVR-005 Layout at 1440x900, 1366x768 and 390x844

**Priority:** Normal · **Requirement:** - · **Labels:** ui, responsive · **Status:** Draft

**Objective:** Matches approved design (docs/design/html/manager-overview.html).

**Precondition:** Manager.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | View each size; collapse and expand the rail; hover truncated names | - | No overlap or clipped columns; rail state persists; tooltips show full text |

## 11 Building console/Gate log and export

### LOG-001 Log lists every event newest first

**Priority:** High · **Requirement:** FR-24 · **Labels:** smoke · **Status:** Draft

**Objective:** Complete record.

**Precondition:** Entries, exits, denial, refusal, auto close.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Open /log | - | All rows with time, plate, way, company, reason, gate, decision |

### LOG-002 Filters

**Priority:** High · **Requirement:** FR-24 · **Labels:** positive · **Status:** Draft

**Objective:** Date, company, decision, flagged.

**Precondition:** Varied data over 3 days.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Filter each alone and combined | - | Only matching rows; filters stay in the form |
| 2 | From later than To | - | "No events match." |

### LOG-003 Date filter and displayed time use the same time zone

**Priority:** High · **Requirement:** FR-24 · **Labels:** boundary, defect-suspect · **Status:** Draft

**Objective:** Filter days are India time but the table shows UTC. Code review suggests FAIL.

**Precondition:** Event at 00:30 IST (19:00 UTC previous day).

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Filter that India date | - | Expected: row found AND shows that date and local time. Table currently shows the previous day in UTC |

### LOG-004 Junk query parameters

**Priority:** Normal · **Requirement:** FR-24 · **Labels:** negative · **Status:** Draft

**Objective:** Ignored safely.

**Precondition:** -

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | ?from=2026-02-31&company=abc&result=XYZ&cursor=zzz | - | Page loads; bad values ignored |

### LOG-005 Paging with cursor

**Priority:** Normal · **Requirement:** FR-24 · **Labels:** boundary · **Status:** Draft

**Objective:** 50 per page.

**Precondition:** 120 events, some with identical timestamps.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Page with "Older events" to the end, with a filter applied | - | No duplicates or gaps; filter preserved |

### LOG-006 CSV export

**Priority:** High · **Requirement:** FR-24,FR-32 · **Labels:** smoke · **Status:** Draft

**Objective:** Export matches the filter and is audited.

**Precondition:** Filtered log.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Press Download CSV | - | gate-log.csv with header time,direction,plate,company,result,reason,flagged,gate; same rows; opens cleanly in Excel |
| 2 | Check audit_log | - | log.exported with row count |

### LOG-007 Formula injection is neutralised in CSV

**Priority:** High · **Requirement:** T10 · **Labels:** security · **Status:** Draft

**Objective:** Safe to open.

**Precondition:** Company or gate named =HYPERLINK("http://x") or +1.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Export and open | - | Cell starts with an apostrophe; no formula runs |

### LOG-008 Export cap

**Priority:** Normal · **Requirement:** FR-24 · **Labels:** boundary, gap · **Status:** Draft

**Objective:** Known issue 26.

**Precondition:** 5001+ events.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Export | - | Expected: user is told it was cut at 5000. Today silent |

### LOG-009 Company admin log and export are limited to own events

**Priority:** High · **Requirement:** T1 · **Labels:** security · **Status:** Draft

**Objective:** Isolation.

**Precondition:** Company A admin.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | View and export, also with company=&lt;B id&gt; | - | Only A events; no company selector |

## 12 Rules configuration/Settings and gates

### SET-001 Save settings and they take effect

**Priority:** High · **Requirement:** FR-25 · **Labels:** smoke · **Status:** Draft

**Objective:** Rules drive the gate.

**Precondition:** Manager.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Change quota mode and unknown policy, Save | - | "Saved."; next lookup follows the new rule; audit settings.updated |

### SET-002 Range validation

**Priority:** High · **Requirement:** FR-25 · **Labels:** boundary · **Status:** Draft

**Objective:** Server enforces ranges.

**Precondition:** Bypass browser limits.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Total bays 0, 100000, -1, 100001 | - | First two saved, others "Check the numbers..." |
| 2 | Escalation 1, 30, 0, 31; SMS 0, 30, 31; expiry 5, 120, 4, 121; auto close 6, 48, 5, 49 | - | Inside range saved; outside refused |
| 3 | Expiry equal to or less than escalation | 10 and 10 | Refused |
| 4 | Blank field, text, decimals | - | Refused, old values kept |

### SET-003 Approval window, pass defaults and retention settings are editable

**Priority:** Normal · **Requirement:** FR-25 · **Labels:** manager, gap · **Status:** Draft

**Objective:** Known issue 30, partly missing.

**Precondition:** -

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Look for the fields | - | Expected per FR-25; approval window is absent today |

### GTS-001 Add and rename gates

**Priority:** Normal · **Requirement:** FR-1b · **Labels:** positive, validation · **Status:** Draft

**Objective:** Gate management.

**Precondition:** Manager.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Add "Service gate" | - | "Added."; shown on guard screen after reload |
| 2 | Add the same name again | - | "A gate with that name already exists." |
| 3 | Rename to 61 characters or blank | - | "Enter a gate name of 1 to 60 characters." |

### BLK-001 Add to and remove from the blocklist

**Priority:** High · **Requirement:** FR-10 · **Labels:** smoke · **Status:** Draft

**Objective:** Blocklist management.

**Precondition:** Manager.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Add a plate with a reason | typed with spaces | "Added."; normalised; next lookup Refused |
| 2 | Remove it | - | "Removed."; lookup no longer refused |

### BLK-002 Blocklist validation

**Priority:** Normal · **Requirement:** FR-10 · **Labels:** validation, negative · **Status:** Draft

**Objective:** Clean errors.

**Precondition:** -

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Add the same plate twice | - | "That plate is already on the blocklist." |
| 2 | Invalid plate | AB1 | Plate message |
| 3 | Reason 201 characters | - | "The reason can be at most 200 characters." |

### BLK-003 Blocklisting a vehicle that is inside

**Priority:** Normal · **Requirement:** FR-10 · **Labels:** decision · **Status:** Draft

**Objective:** Exit still possible.

**Precondition:** REG-A inside, then blocklisted.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Guard checks REG-A | - | Already inside with Check out; exit recorded; re-entry refused |

### SYNC-001 Review and resolve sync issues

**Priority:** High · **Requirement:** FR-13 · **Labels:** smoke · **Status:** Draft

**Objective:** Manager closes issues.

**Precondition:** One issue of each kind.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Open /sync | - | Readable issue, plate, happened, received |
| 2 | Press Resolve | - | "Marked as resolved."; row gone; audit row |
| 3 | Replay Resolve | - | "not found"; original resolver unchanged |

## 13 Plate reading/Photo capture

### PHO-001 Photo fills the plate box and nothing is decided

**Priority:** High · **Requirement:** FR-26 · **Labels:** smoke, photo · **Status:** Draft

**Objective:** Guard confirms before any decision.

**Precondition:** npm run reader; gate screen.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Press Read from a photo and pick a demo plate | apps/web/public/demo-plates | Plate box filled; "Read from the photo (NN% sure). Check every letter..."; no result card |
| 2 | Press Check | - | Decision for the text in the box |

### PHO-002 Edited text drives the decision

**Priority:** High · **Requirement:** FR-26 · **Labels:** photo · **Status:** Draft

**Objective:** Confirmed, not read, text is used.

**Precondition:** Photo read done.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Change one character and press Check | - | Decision for the edited plate; plate_read keeps both text_read and text_confirmed |

### PHO-003 Reader not running or slow

**Priority:** High · **Requirement:** FR-26 · **Labels:** photo, reliability · **Status:** Draft

**Objective:** Degrades to typing.

**Precondition:** Reader stopped; also a 7 s delayed stub.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Upload a photo | - | "Photo reading is not available right now. Type the plate" within about 6 s; no error page |

### PHO-004 No plate in the picture

**Priority:** Normal · **Requirement:** FR-26 · **Labels:** photo · **Status:** Draft

**Objective:** Honest answer.

**Precondition:** Reader running.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Upload a photo of a wall | - | "No plate found in the photo. Type it instead" |

### PHO-005 Wrong file type, including renamed files

**Priority:** High · **Requirement:** T9 · **Labels:** security, upload · **Status:** Draft

**Objective:** Signature check.

**Precondition:** text file renamed .jpg, GIF, PDF, SVG.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Upload each in the UI and by API | - | Refused: "could not be opened" in UI; API invalid_image_type or image_unreadable; nothing stored |

### PHO-006 Size and pixel limits

**Priority:** High · **Requirement:** T9,T24 · **Labels:** security, boundary · **Status:** Draft

**Objective:** 3 MB and 4 megapixels.

**Precondition:** API session.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | POST 3 MB exactly and 3 MB + 1 byte | - | First processed, second 413 image_too_large |
| 2 | POST a chunked body without Content-Length over 3 MB | - | Cut off with 413 |
| 3 | POST a small PNG declaring 20000x20000 pixels | decompression bomb | image_too_large; server memory stable |
| 4 | POST empty body | - | image_empty |
| 5 | POST truncated JPEG | - | image_unreadable |

### PHO-007 Stored photos are re-encoded, encrypted and stripped

**Priority:** High · **Requirement:** FR-28 · **Labels:** security, privacy · **Status:** Draft

**Objective:** No metadata, no plain image on disk.

**Precondition:** JPEG with GPS EXIF.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Upload, then inspect .local/images | - | File is not a readable image (encrypted) |
| 2 | Decrypt with the app key in a test | - | JPEG, long side at most 1600, no EXIF, orientation applied |

### PHO-008 Upload rate limit

**Priority:** High · **Requirement:** T27 · **Labels:** rate-limit · **Status:** Draft

**Objective:** 20 per minute per user, 120 per building.

**Precondition:** API session.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Send 21 uploads in a minute | - | 21st: 429, UI "Too many photos too fast..." |
| 2 | Wait 60 s | - | Works again |

### PHO-009 Expired photos are deleted

**Priority:** High · **Requirement:** FR-28 · **Labels:** retention, worker · **Status:** Draft

**Objective:** Retention job.

**Precondition:** plate_read with delete_after in the past.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Run the worker photo job | - | File removed; image_key null; text fields kept; a failing row does not block others |

### PHO-010 Only guards of the building can upload and confirm

**Priority:** High · **Requirement:** T1 · **Labels:** security · **Status:** Draft

**Objective:** Authorisation.

**Precondition:** -

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Upload as company admin | - | 403 |
| 2 | Confirm another building's plateReadId | - | No change; lookup still works |

### PHO-011 Accuracy and latency against the pre-set bar

**Priority:** Normal · **Requirement:** NFR-2 · **Labels:** accuracy · **Status:** Draft

**Objective:** Regression check of the reader.

**Precondition:** npm run reader:accuracy.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Run it and compare with docs/reader-accuracy.md | - | Easy and medium at least 90%; hard at least 75% (known: 40%, not met); p95 under 4 s (known: 4.2 s) |

### PHO-012 Real phone photos

**Priority:** Normal · **Requirement:** FR-26 · **Labels:** photo, exploratory · **Status:** Draft

**Objective:** Untested area (known issue 35).

**Precondition:** Printed synthetic plates photographed with a phone.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Try day, night, angle, distance, glare | 20 photos | Record read rate; typed entry always available |

### PHO-013 Reader service is local only

**Priority:** Normal · **Requirement:** T24 · **Labels:** security · **Status:** Draft

**Objective:** Not reachable from the network.

**Precondition:** Reader running.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Call port 8090 from another machine | - | Connection refused |

### PHO-014 The reader engine can be swapped without changing the app

**Priority:** Normal · **Requirement:** FR-27 · **Labels:** maintainability, photo · **Status:** Draft

**Objective:** The rest of the system depends only on the PlateReader interface.

**Precondition:** A stub reader service that answers with a fixed plate.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Point READER_URL at the stub and restart the web app | stub plate | Photo upload fills the box with the stub plate; no app code changed |
| 2 | Make the stub return malformed JSON, HTTP 500 and an over-long text | - | "Photo reading is not available" or "No plate found"; no error page |

## 14 Background jobs/Worker

### WRK-001 Auto-close of stale entries

**Priority:** High · **Requirement:** FR-12 · **Labels:** worker · **Status:** Draft

**Objective:** System exit after auto_close_hours.

**Precondition:** auto close 6 h; a vehicle with since 7 h ago and one 5 h ago.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Run the worker | - | Old one gets OUT "Auto closed" with reason Closed by the system; counters down; new one untouched; no event updated |

### WRK-002 Nightly occupancy recompute fixes drift

**Priority:** High · **Requirement:** FR-8 · **Labels:** worker · **Status:** Draft

**Objective:** Counters match vehicle_inside.

**Precondition:** Corrupt a counter in the database.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Run recompute | - | Corrected; audit occupancy.drift_corrected |

### WRK-003 Worker stopped then started

**Priority:** Normal · **Requirement:** - · **Labels:** worker, reliability · **Status:** Draft

**Objective:** Catches up.

**Precondition:** Due escalations, expiries, messages while stopped.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Start the worker | - | All processed once; no duplicate mail; expired requests are expired, not escalated |

### WRK-004 Expired passes are marked expired

**Priority:** Normal · **Requirement:** FR-21 · **Labels:** worker, gap · **Status:** Draft

**Objective:** Known issue 34.

**Precondition:** Pass past valid_to.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Inspect status in the database after a worker pass | - | Expected EXPIRED; today stays ACTIVE (UI shows Expired) and its code stays reserved |

### WRK-005 Nothing depends on a WhatsApp adapter

**Priority:** Low · **Requirement:** FR-31 · **Labels:** notifications, design-check · **Status:** Draft

**Objective:** The optional channel is not part of version 1 and nothing needs it.

**Precondition:** Default configuration.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Run the app, raise a request and create a pass | - | Inbox, email and SMS rows only; no error about a missing channel |
| 2 | Search the code for imports of a WhatsApp adapter | ripgrep "whatsapp" | No module outside the notification interface depends on it |

## 15 Security and audit/Audit

### AUD-001 Every listed action writes an audit row

**Priority:** High · **Requirement:** FR-32 · **Labels:** security, audit · **Status:** Draft

**Objective:** Accountability.

**Precondition:** Fresh database.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Perform: sign-in success and failure, logout, session revoke, invite, disable, device register and revoke, vehicle add and CSV, company change, settings, gate, blocklist, entry, exit, refusal, request create/approve/decline/cancel/revoke/escalate/expire, pass create and revoke, CSV export, auto close | - | One row each with actor, action, subject, building, time |
| 2 | Look for secrets in detail columns | - | No password, raw token, code or device key |

### AUD-002 Audit cannot be edited or forged

**Priority:** High · **Requirement:** T11 · **Labels:** security, audit · **Status:** Draft

**Objective:** Append only.

**Precondition:** DB access.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | UPDATE, DELETE, TRUNCATE as app_rw and app_worker | - | Denied |
| 2 | Insert a row for another building or another actor as app_rw | - | Denied |

## 15 Security and audit/Web security

### SEC-001 Security headers on all pages

**Priority:** High · **Requirement:** T7 · **Labels:** security, headers · **Status:** Draft

**Objective:** Baseline headers.

**Precondition:** Production build.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | curl -I several pages | - | CSP frame-ancestors 'none', X-Frame-Options DENY, nosniff, Referrer-Policy |

### SEC-002 Full CSP with nonces and HSTS

**Priority:** High · **Requirement:** T7 · **Labels:** security, gap · **Status:** Draft

**Objective:** Stage 6 item, expected to FAIL today.

**Precondition:** -

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Inspect headers | - | Expected per doc 05: script-src with nonce and Strict-Transport-Security |

### SEC-003 Stored XSS sweep

**Priority:** High · **Requirement:** T7 · **Labels:** security, xss · **Status:** Draft

**Objective:** All free text is escaped.

**Precondition:** -

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Put payloads in names, company, gate, owner, visitor, purpose, block reason, device label | &lt;script&gt;alert(1)&lt;/script&gt;, "&gt;&lt;img src=x onerror=alert(1)&gt; | Shown as text on every page, email, pass page and CSV |

### SEC-004 SQL injection sweep

**Priority:** High · **Requirement:** T8 · **Labels:** security, injection · **Status:** Draft

**Objective:** Parameterised queries.

**Precondition:** -

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Put ' OR '1'='1 in search, filters, login, forms, API bodies | - | No extra data, no 500 |

### SEC-009 NUL and control characters in input

**Priority:** Normal · **Requirement:** - · **Labels:** security, injection, defect · **Status:** Draft

**Objective:** Odd bytes are rejected, not crashed on.

**Precondition:** Signed in.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Open /vehicles?q=%00 | %00 | Empty result or a clear message, never HTTP 500 |
| 2 | Put a NUL or control character into search, forms and API bodies | \u0000 | Clean refusal everywhere |

### SEC-005 Errors leak no internals

**Priority:** High · **Requirement:** - · **Labels:** security · **Status:** Draft

**Objective:** Uniform errors.

**Precondition:** Stop the database.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Use the UI and API | - | Generic message or {"error":{"code":"internal"}}; no stack, SQL or paths |

### SEC-006 Dev outbox is absent in production

**Priority:** High · **Requirement:** - · **Labels:** security · **Status:** Draft

**Objective:** Codes and links are not public.

**Precondition:** next build and start.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Open /dev/outbox | - | 404 |

### SEC-007 Secrets and dependencies

**Priority:** Normal · **Requirement:** T17 · **Labels:** security · **Status:** Draft

**Objective:** Clean repository.

**Precondition:** -

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Run node tools/scan-secrets.mjs and npm audit | - | No secrets; no high severity |

### SEC-008 ZAP baseline on staging

**Priority:** Normal · **Requirement:** T16 · **Labels:** security · **Status:** Draft

**Objective:** Stage 6.

**Precondition:** Staging deployment (needs budget decision).

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Run ZAP baseline | - | No high or medium alerts unexplained |

## 16 Demo mode (planned Stage 5)/Sandbox

### DEMO-001 Create a sandbox after proof of work

**Priority:** High · **Requirement:** DEMO-1 · **Labels:** planned, smoke · **Status:** Draft

**Objective:** Private demo in under 10 s.

**Precondition:** Stage 5 built.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Open the demo, complete the check | - | Seeded sandbox with role switcher within 10 s including cold start |
| 2 | Submit without or with a reused proof | - | Refused |

### DEMO-002 Expiry deletes everything

**Priority:** High · **Requirement:** DEMO-2 · **Labels:** planned · **Status:** Draft

**Objective:** 24 h idle or 72 h total.

**Precondition:** Sandbox with photos.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Force expiry and run the job | - | Zero rows in every table, zero files, sessions dead |

### DEMO-003 Sandbox limits and global cap

**Priority:** High · **Requirement:** DEMO-5 · **Labels:** planned · **Status:** Draft

**Objective:** Cost control.

**Precondition:** -

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Create 4 sandboxes from one IP in an hour, then with spoofed X-Forwarded-For | - | 4th refused; spoofing does not help |
| 2 | Reach the global cap | - | Friendly message; owner invitation pool still works |

### DEMO-004 Role switch and isolation between sandboxes

**Priority:** High · **Requirement:** DEMO-8,T21 · **Labels:** planned · **Status:** Draft

**Objective:** No escape.

**Precondition:** Two sandboxes.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Switch roles; tamper with ids of the other sandbox; call platform endpoints | - | Session rotated on switch; other sandbox invisible; 403 on platform |

### DEMO-005 Outbox and banner

**Priority:** High · **Requirement:** DEMO-3,DEMO-4 · **Labels:** planned · **Status:** Draft

**Objective:** Safe demo.

**Precondition:** -

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Trigger messages | - | Visible only in own outbox; banner "Demo with synthetic data..." on every page |

### DEMO-006 Public pages show no free text

**Priority:** High · **Requirement:** DEMO-9 · **Labels:** planned · **Status:** Draft

**Objective:** No attacker content.

**Precondition:** -

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Create request and pass with custom text | - | /r and /p show preset text only |

### DEMO-007 Guided tour, docs page and 2-minute success

**Priority:** Normal · **Requirement:** DEMO-6,DEMO-7 · **Labels:** planned, usability · **Status:** Draft

**Objective:** First-time visitor succeeds.

**Precondition:** 3 people who never saw the app.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Ask each to complete the unknown-car scenario unaided, timed | - | All 3 under 2 minutes; issues noted; docs page links work |

## 17 Operations and release (planned Stage 6-7)/Operations

### OPS-001 Clean machine setup

**Priority:** High · **Requirement:** HANDOFF · **Labels:** setup, smoke · **Status:** Draft

**Objective:** Documented start works.

**Precondition:** Fresh clone, Docker, Node 22.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Follow the README: env, npm install, db up, migrate, seed, dev, worker, reader | - | App on 127.0.0.1:3000; credentials file written; no undocumented step |

### OPS-002 Migrations on an empty and on a seeded database

**Priority:** High · **Requirement:** - · **Labels:** database · **Status:** Draft

**Objective:** Safe upgrades.

**Precondition:** -

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Apply all migrations both ways | - | Success; occupancy rows exist for every building; seed does not overwrite data |

### OPS-003 Backup restore drill

**Priority:** High · **Requirement:** NFR-7 · **Labels:** planned, recovery · **Status:** Draft

**Objective:** Restore works.

**Precondition:** Staging.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Restore into a clean database and run smoke | - | Data intact; drill logged |

### OPS-004 Load test and cold start

**Priority:** Normal · **Requirement:** NFR-1,NFR-3 · **Labels:** planned, performance · **Status:** Draft

**Objective:** Demo survives traffic.

**Precondition:** Staging, k6.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | 50 concurrent users on lookup and sandbox creation | - | p95 targets met; cold start under 10 s; no errors |

### OPS-007 Hosting stays within the owner's budget

**Priority:** Normal · **Requirement:** NFR-8 · **Labels:** planned, cost · **Status:** Draft

**Objective:** Monthly cost does not exceed the figure set in ADR-009.

**Precondition:** Owner has set a budget; staging or production running for 30 days.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Read the provider's billing page for the period | - | Total at or below the budget; usage alerts configured |
| 2 | Check what happens at the limit (sandbox cap, photo storage) | - | The demo degrades with a message instead of adding cost |

### OPS-005 Browser and device matrix

**Priority:** Normal · **Requirement:** - · **Labels:** compatibility · **Status:** Draft

**Objective:** Works where users are.

**Precondition:** -

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Run the smoke set on Chrome, Edge, Firefox, Safari iOS, Chrome Android | - | All pass; differences logged |

### OPS-006 Public page and README checks

**Priority:** Normal · **Requirement:** Stage 7 · **Labels:** planned, release · **Status:** Draft

**Objective:** A stranger can find the demo and docs.

**Precondition:** Public deployment.

| # | Step | Test data | Expected result |
|---|------|-----------|-----------------|
| 1 | Follow the public link, open demo and documentation links | - | No broken links, no secrets or personal data, screenshots current |
