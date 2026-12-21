# 06 · Synthetic data plan

All data in development, tests, and the public demo is generated or taken from clearly public sources. No real person, company, vehicle or building is used.

## 1. Rules

1. **No real data, ever.** Not for testing, not "just temporarily".
2. Fake names come from a generator with a fixed seed. Company names are invented and checked to avoid real businesses (use obviously fictional names such as "Acme Corp", "Brightpath Labs", plus a generated suffix).
3. Phone numbers are deliberately **invalid** Indian numbers (a +91 mobile number starting with 0 to 5 cannot be real because valid mobile numbers start with 6 to 9; **Verify** this rule), and are never dialled because real SMS is disabled in the demo. No reserved fictional range is assumed to exist. Emails use the reserved domains `example.com`, `example.org` or `.test`.
4. Plates are generated, not copied from real vehicles. Generated plates follow the real format so the validator is exercised, but are random. **Verify** that a generated plate is not trivially a famous or official plate (skip special series such as armed forces and diplomatic formats).
5. Images are rendered by our own generator. Third-party images are used only if the licence clearly allows it, and the licence is recorded in `docs/data-sources.md` (see section 4).
6. The seed is deterministic: the same seed produces the same data, so tests are repeatable.

## 2. What is generated

| Dataset | Volume (demo sandbox) | Volume (test suite) | Notes |
|---------|----------------------|---------------------|-------|
| Building | 1 | 2 to 3 | Two or more buildings are needed to test isolation |
| Gates | 2 | 2 | |
| Companies | 5 | 6 | Different bay limits, one at limit, one over limit, one suspended |
| Users | 1 building manager, 2 guards, 5 company admins (one per company) | 20 | Fixed demo passwords are **not** used; role switching creates a session without a password |
| Vehicles | 60 | 500 | Mix of active, inactive, expired, two-wheelers; includes look-alike pairs (O/0, I/1, 8/B) |
| Visitor passes | 8 | 100 | Valid now, future, expired, revoked, used |
| Gate events | 150 over 14 days | 5,000 | Realistic daily pattern with peaks; a few never-checked-out |
| Access requests | 10 in all states | 200 | |
| Blocklist | 3 | 10 | |
| Plate images | 12 | 300 | See section 3 |

## 3. Plate image generator

A script renders plates using an open font onto simple backgrounds, then applies variations:

- Rotation up to 12°, perspective skew, blur, noise, low light, glare band, partial dirt overlay.
- Plate styles: standard white-on-black, commercial (yellow), two-wheeler (two-line), BH series.
- Each image has a label file with the true text, so reader accuracy can be measured exactly.

Use of the images:
- **Accuracy test:** run the reader on the 300 test images and record exact-match rate per variation. The pass bar is written down **before** the run (ADR-007).
- **Demo:** 12 images the visitor can pick from in the guard screen, in place of using a camera.

Limit: synthetic images are easier than real ones. The documentation states this plainly and does not claim real-world accuracy.

## 4. External public sources (optional)

If extra realism is wanted, public datasets of plate images may be used for testing only after checking the licence. For each source record in `docs/data-sources.md`: name, URL, licence, date checked, how it is used, and whether redistribution is allowed. Images from a source that does not allow redistribution are never committed to the repository or shown in the public demo; they may be used locally for a private accuracy test only. **Verify** each licence yourself. This plan does not assume any particular dataset is usable.

## 5. Keeping demo data safe

- Sandbox data is isolated by row level security like any tenant.
- Free-text fields are length limited (names 60, purpose 80, notes 200) and shown with a reminder not to enter real data.
- Uploaded images in the demo are restricted to the built-in sample set by default. Free upload can be enabled by a flag for testing, with extra limits (size, rate, automatic deletion after 1 hour, a shorter retention than the building setting).
- The `sandbox_expiry` job (every 10 minutes) deletes the sandbox's storage prefix, then its rows, and a check verifies that no orphaned rows remain, including users and sessions.
- Exports from the demo contain only that sandbox's data and are watermarked "synthetic".

## 6. Generator deliverables

- `seed/` module with `generateSandbox(seed)` and `generateTestWorld(seed)`.
- `seed/plates.ts` plate generator with format tests.
- `tools/make-plate-images` script with labels.
- A test that fails if a generated email is outside the reserved domains or a generated phone could be a valid mobile number.
