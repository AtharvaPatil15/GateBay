/**
 * Creates a platform admin and prints the link where they choose a password. It works once and for 24 hours.
 * Usage: npm run admin:create -- <email> <name>. Runs with the migration role, never the web app's, so a web bug
 * cannot create one. Running it again for somebody who never used the link gives a new link and ends the old one; any
 * other existing account is refused. No password is ever typed here: a command line ends up in the shell history.
 */
import { hashToken, newToken } from '@gatebay/shared';
import { z } from 'zod';
import { createPlatformAdmin } from '../packages/db/src/platform';

const HOURS = 24;
const fail = (m: string): never => {
  console.error(m);
  process.exit(1);
};

const url = process.env.DATABASE_URL_MIGRATE;
if (!url) fail('DATABASE_URL_MIGRATE is not set. Copy .env.example to .env.');
// The same rule as the sign-in form, so an address accepted here can also sign in.
const email = z.string().trim().toLowerCase().email().max(254).safeParse(process.argv[2]);
const name = z.string().trim().min(1).max(80).safeParse(process.argv.slice(3).join(' '));
if (!email.success || !name.success) fail('Usage: npm run admin:create -- <email> <name>');

const token = newToken();
const created = await createPlatformAdmin(url!, {
  email: email.data!,
  displayName: name.data!,
  tokenHash: hashToken(token),
  expiresAt: new Date(Date.now() + HOURS * 3_600_000),
});
if (!created) fail('That email address already has an account. Nothing was changed.');
const base = (process.env.APP_URL ?? 'http://localhost:3000').replace(/\/$/, '');
console.log(`${base}/accept?token=${token}`);
console.log(`(works once, for ${HOURS} hours)`);
