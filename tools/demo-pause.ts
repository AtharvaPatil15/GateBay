/**
 * The demo pause switch. `npm run demo:pause -- on` stops new demo sandboxes at once (people already inside keep
 * working); `-- off` lets them start again; `-- status` shows the state. Runs with the migration role, never the web
 * app's, so a web bug cannot flip it.
 */
import { demoPauseCommand } from '../packages/db/src/demo-pause';

const url = process.env.DATABASE_URL_MIGRATE;
if (!url) {
  console.error('DATABASE_URL_MIGRATE is not set. Copy .env.example to .env.');
  process.exit(1);
}
const arg = process.argv[2];
if (arg !== 'on' && arg !== 'off' && arg !== 'status') {
  console.error('Usage: npm run demo:pause -- on|off|status');
  process.exit(1);
}
console.log(await demoPauseCommand(url, arg));
