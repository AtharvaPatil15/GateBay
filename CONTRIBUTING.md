# Contributing

Set-up is in the [README](README.md#run-it-locally).

## From change to main

1. **Branch** from an up-to-date `main`: `fix/…`, `feature/…` or `docs/…`. Nobody pushes to `main` directly.
2. **Check locally** with `npm run check`: lint, format, types, unit and database tests with coverage, secret scan and dependency audit. It needs the development database (`npm run db:up`). Browser tests are separate: `npm run e2e`.
3. **Open a pull request** and fill in the template. Keep it to one subject.
4. **Checks run by themselves.** `ci-passed` must be green. It covers every job in `.github/workflows/ci.yml`.
5. **Squash and merge.** One pull request becomes one commit on `main`, and its title becomes the commit subject.
6. When deploys are switched on, that commit is deployed after its checks pass ([guide](docs/deployment.md#9-automatic-deploys)).

## Rules that the checks enforce

- Application code reaches the database only through `@gatebay/db`, which sets the tenant for row level security.
- The decision engine keeps 100 percent coverage. The rest may not fall below the numbers in `vitest.config.ts`.
- Files use LF line endings (`.gitattributes`), Prettier formatting and strict TypeScript.

## Rules for people

- A bug fix comes with a test that failed before it.
- Never edit a migration that is on `main`. Add a new one, and keep it working with the version that is still running.
- Only invented data: `example.com` addresses and generated plates.
- A design choice goes in the [decision log](docs/10-decision-log.md). A problem left open goes in [known issues](docs/known-issues.md).
