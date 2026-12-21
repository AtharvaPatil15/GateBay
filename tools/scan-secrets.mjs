// Minimal secret scanner for pre-commit. CI also runs gitleaks, which is stricter.
// Usage: node tools/scan-secrets.mjs [--staged]   (default: all tracked + untracked, not ignored)
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const staged = process.argv.includes('--staged');
const git = (...a) => execFileSync('git', a, { encoding: 'utf8' }).split('\n').filter(Boolean);
const files = staged
  ? git('diff', '--cached', '--name-only', '--diff-filter=ACM')
  : git('ls-files', '--cached', '--others', '--exclude-standard');

const rules = [
  ['private key', /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/],
  ['AWS access key', /\bAKIA[0-9A-Z]{16}\b/],
  ['GitHub token', /\bgh[pousr]_[A-Za-z0-9]{36,}\b/],
  ['Slack token', /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/],
  ['Stripe live key', /\bsk_live_[A-Za-z0-9]{16,}\b/],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  [
    'password in a URL',
    /\b[a-z]+:\/\/[^\s:@/]+:(?!gatebay_dev_only|password|changeme|\$\{)[^\s:@/]{6,}@(?!localhost|127\.0\.0\.1)[^\s/]+/i,
  ],
];
const skip = /\.(png|jpg|jpeg|gif|webp|ico|woff2?|ttf|lock)$|package-lock\.json$/;

let bad = 0;
for (const f of files) {
  if (skip.test(f)) continue;
  if (f === '.env') {
    console.error(`${f}: .env must never be committed`);
    bad++;
    continue;
  }
  let text;
  try {
    text = readFileSync(f, 'utf8');
  } catch {
    continue;
  }
  for (const [name, re] of rules) {
    if (re.test(text)) {
      console.error(`${f}: possible ${name}`);
      bad++;
    }
  }
}
if (bad) {
  console.error(`\n${bad} possible secret(s) found. Move them to .env (git-ignored).`);
  process.exit(1);
}
console.log(`scan-secrets: ${files.length} files clean`);
