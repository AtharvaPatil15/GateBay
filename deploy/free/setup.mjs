// Prepares a managed PostgreSQL (such as Neon's free plan) for GateBay, from your own computer:
//   npm run free:setup
// Reads DATABASE_URL_ADMIN (the owner's address) from .env.free, creates the roles with random passwords, applies the
// migrations, and writes the addresses the host needs back into .env.free. Safe to run again: it keeps the passwords.
// Run it after every update that has new migrations.
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

const file = '.env.free';
const stop = (m) => {
  console.error(`free:setup: ${m}`);
  process.exit(1);
};
if (!existsSync(file)) {
  writeFileSync(
    file,
    '# Private: never commit or share this file.\n# The connection string of the database owner, WITHOUT "-pooler" in its name.\nDATABASE_URL_ADMIN=\n',
    { mode: 0o600 },
  );
  stop(`made ${file}. Put the database address in it and run this again.`);
}
const old = parseEnv(readFileSync(file, 'utf8'));
if (!old.DATABASE_URL_ADMIN) stop(`DATABASE_URL_ADMIN is empty in ${file}`);
const admin = new URL(old.DATABASE_URL_ADMIN);
// A pooler does not pass on the session settings the app relies on.
if (admin.hostname.includes('-pooler')) stop('use the direct address, without "-pooler"');

const accounts = {
  MIGRATE: 'app_migrate',
  APP: 'app_rw',
  WORKER: 'app_worker',
  AUDIT: 'audit_retention',
};
const passwords = {};
const address = {};
for (const [name, user] of Object.entries(accounts)) {
  const key = `DB_${name}_PASSWORD`;
  passwords[key] = old[key] || randomBytes(32).toString('hex');
  const url = new URL(admin);
  url.username = user;
  url.password = passwords[key];
  address[name] = url.toString();
}

// Written first: if a later step fails, the next run must use the same passwords.
writeFileSync(
  file,
  [
    '# Private: never commit or share this file.',
    `DATABASE_URL_ADMIN=${old.DATABASE_URL_ADMIN}`,
    ...Object.entries(passwords).map(([k, v]) => `${k}=${v}`),
    '',
    '# Copy these four into the host. Nothing else from this file belongs there.',
    `DATABASE_URL_APP=${address.APP}`,
    `DATABASE_URL_WORKER=${address.WORKER}`,
    `DATABASE_URL_AUDIT_RETENTION=${address.AUDIT}`,
    `APP_SECRET=${old.APP_SECRET || randomBytes(32).toString('hex')}`,
    '',
  ].join('\n'),
  { mode: 0o600 },
);

const run = (args, env) => {
  const r = spawnSync(process.execPath, args, {
    stdio: 'inherit',
    env: { ...process.env, ...env },
  });
  if (r.status !== 0) stop('that step failed; fix it and run this again');
};
run(['deploy/scripts/setup-db.mjs'], { ...passwords, DATABASE_URL_ADMIN: old.DATABASE_URL_ADMIN });
run(
  ['node_modules/prisma/build/index.js', 'migrate', 'deploy', '--config', 'db/prisma.config.ts'],
  {
    DATABASE_URL_MIGRATE: address.MIGRATE,
  },
);
console.log(`\nThe database is ready. The values for the host are in ${file}.`);
