import { resolve } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync } from 'node:fs';
import { seedLocal } from './seed';

/** One command to run GateBay locally: database up, migrated, seeded when empty, then the web app. */
const run = (cmd: string, args: string[], opts: { cwd?: string } = {}) => {
  const r = spawnSync(cmd, args, {
    stdio: 'inherit',
    shell: process.platform === 'win32' && cmd !== process.execPath,
    ...opts,
  });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed`);
};

if (!existsSync('.env')) {
  copyFileSync('.env.example', '.env');
  console.info('dev: created .env from .env.example (local development values only)');
}
process.loadEnvFile('.env');

console.info('dev: starting the database');
run('docker', ['compose', 'up', '-d', '--wait', 'db']);
console.info('dev: applying migrations');
run(process.execPath, [
  'node_modules/prisma/build/index.js',
  'migrate',
  'deploy',
  '--config',
  'db/prisma.config.ts',
]);
if (!existsSync('db/generated'))
  run(process.execPath, [
    'node_modules/prisma/build/index.js',
    'generate',
    '--config',
    'db/prisma.config.ts',
  ]);
await seedLocal();

/** The web app gets only what it needs: no superuser, migration, worker or retention connection strings. */
function appEnv(): NodeJS.ProcessEnv {
  const e = { ...process.env };
  for (const k of [
    'DATABASE_URL_ADMIN',
    'DATABASE_URL_MIGRATE',
    'DATABASE_URL_WORKER',
    'DATABASE_URL_AUDIT_RETENTION',
    'POSTGRES_PASSWORD',
  ])
    delete e[k];
  return e;
}

console.info('dev: starting the web app at http://localhost:3000');
const web = spawn(
  process.execPath,
  [resolve('node_modules/next/dist/bin/next'), 'dev', '-p', '3000', '-H', '127.0.0.1'],
  {
    cwd: 'apps/web',
    stdio: 'inherit',
    env: { ...appEnv(), NEXT_TELEMETRY_DISABLED: '1' },
  },
);
web.on('exit', (code) => process.exit(code ?? 0));
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => web.kill());
