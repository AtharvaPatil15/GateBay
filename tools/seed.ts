import { mkdirSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { generateTestWorld } from '@gatebay/seed';
import { deviceKeyHmac, hashPassword, newToken } from '@gatebay/shared';
import { seedIfEmpty } from '../packages/db/src/seed-apply';

/**
 * Seeds the local development database with the synthetic world (docs/06). Passwords are random per run and are
 * written to the git-ignored .local/credentials.txt, never printed and never committed.
 */
export async function seedLocal(): Promise<void> {
  const url = process.env.DATABASE_URL_ADMIN;
  const secret = process.env.APP_SECRET;
  if (!url || !secret)
    throw new Error('DATABASE_URL_ADMIN and APP_SECRET must be set (copy .env.example to .env)');
  const world = generateTestWorld(20261221);
  const passwords: Record<string, string> = {};
  const passwordHashes: Record<string, string> = {};
  for (const u of world.users) {
    passwords[u.email] = `${newToken().slice(0, 16)}-${newToken().slice(0, 8)}`;
    passwordHashes[u.email] = await hashPassword(passwords[u.email]!);
  }
  const deviceKey = newToken();
  const done = await seedIfEmpty(url, world, {
    passwordHashes,
    deviceKeyHmac: deviceKeyHmac(secret, deviceKey),
    deviceLabel: 'Main gate phone (synthetic)',
  });
  if (!done) {
    console.info('seed: database already has data, nothing changed');
    return;
  }
  const lines = [
    'GateBay local development credentials (synthetic accounts, this machine only). Do not commit.',
    'Managers and company admins also get a one-time code, which is printed in the dev server console (no email is sent).',
    '',
    ...world.users.map(
      (u) =>
        `${u.role.padEnd(17)} ${u.email.padEnd(40)} ${passwords[u.email]}${u.companyId ? `   (${world.companies.find((c) => c.id === u.companyId)!.name})` : ''}`,
    ),
    '',
    `Guard device key (paste it on the guard sign-in): ${deviceKey}`,
  ];
  mkdirSync('.local', { recursive: true });
  writeFileSync('.local/credentials.txt', lines.join('\n') + '\n');
  console.info(
    `seed: created ${world.companies.length} companies, ${world.users.length} people, ${world.vehicles.length} vehicles. Credentials are in .local/credentials.txt`,
  );
}

// Runs when started directly (npm run db:seed), on Windows and Linux alike; not when dev.ts imports it.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await seedLocal();
