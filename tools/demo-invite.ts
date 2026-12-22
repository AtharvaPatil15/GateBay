/**
 * Prints an owner invitation link for the demo: it skips the entry check and may use the reserved sandbox pool,
 * for example to hand a recruiter a link that always works. Usage: npm run demo:invite -- [days]  (default 7).
 * The link is signed with APP_SECRET, so it only works on a deployment that has the same secret.
 */
import { DemoService } from '../apps/web/src/server/demo';

const secret = process.env.APP_SECRET;
if (!secret || secret.length < 32) {
  console.error('APP_SECRET is not set. Copy .env.example to .env.');
  process.exit(1);
}
const days = Math.min(Math.max(Number(process.argv[2] ?? 7) || 7, 1), 30);
const base = process.env.APP_URL ?? 'http://localhost:3000';
console.log(`${base}/demo?invite=${DemoService.makeInvite(secret, days)}`);
console.log(`(valid for ${days} days)`);
