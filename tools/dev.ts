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

console.info('dev: starting the web app at http://localhost:3000');
const web = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'dev', '-p', '3000'], {
  cwd: 'apps/web',
  stdio: 'inherit',
  env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' },
});
web.on('exit', (code) => process.exit(code ?? 0));
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => web.kill());
