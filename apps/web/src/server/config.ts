import { MIN_SECRET, previousSecrets } from '@gatebay/shared';
import { z } from 'zod';

const DEV_SECRET = 'dev-only-secret-change-me-0123456789abcdef';

// A compose file passes an unset variable as an empty string.
const blankIsUnset = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? undefined : v);

const schema = z.object({
  DATABASE_URL_APP: z.string().min(1),
  APP_SECRET: z.string().min(32, 'APP_SECRET must be at least 32 characters'),
  // After APP_SECRET changes: the older ones, separated by commas. They open stored photos and recognise gate phones
  // registered before the change; nothing new is made with them.
  APP_SECRET_PREVIOUS: z
    .string()
    .optional()
    .transform((v, ctx) => {
      try {
        return previousSecrets(v);
      } catch (e) {
        ctx.addIssue({ code: 'custom', message: (e as Error).message });
        return z.NEVER;
      }
    }),
  APP_URL: z.string().url().default('http://localhost:3000'),
  NOTIFY_MODE: z.literal('fake').default('fake'),
  // Set to 'true' only when a proxy you control sits in front and overwrites X-Forwarded-For.
  TRUSTED_PROXY: z.enum(['true', 'false']).default('false'),
  // Optional: the header the proxy or CDN sets to the real client address (for example cf-connecting-ip or
  // fly-client-ip). Used instead of the last X-Forwarded-For entry, which behind a CDN is the CDN's own address.
  CLIENT_IP_HEADER: z.preprocess(
    blankIsUnset,
    z
      .string()
      .regex(/^[a-z0-9-]{1,40}$/i, 'must be a header name')
      .optional(),
  ),
  // Optional contact or takedown line shown on the /demo page. There is deliberately no default.
  DEMO_CONTACT: z.preprocess(blankIsUnset, z.string().trim().max(200).optional()),
  // Optional link to the source code, shown on the /demo page. https only, so it can never be a script address.
  DEMO_REPO_URL: z.preprocess(
    blankIsUnset,
    z
      .string()
      .trim()
      .url()
      .regex(/^https:\/\//i, 'must be an https address')
      .optional(),
  ),
  // Plate photos: encrypted files in this folder, and the optional reader service (ADR-007, FR-26 to FR-28).
  IMAGE_DIR: z.string().default('.local/images'),
  READER_URL: z.string().url().default('http://127.0.0.1:8090'),
  // Sent to the reader with every photo. The reader requires it unless it listens on this computer only.
  READER_SECRET: z.preprocess(
    blankIsUnset,
    z
      .string()
      .min(MIN_SECRET, `must be at least ${MIN_SECRET} characters`)
      .regex(/^[\x21-\x7e]+$/, 'must be plain characters without spaces')
      .optional(),
  ),
  READER_TIMEOUT_MS: z.coerce.number().int().min(200).max(30000).default(6000),
  // Demo mode: anyone may get a private sandbox (doc 01 section 6). Off unless set. Real providers stay off either way.
  DEMO_MODE: z.enum(['true', 'false']).default('false'),
  DEMO_MAX_SANDBOXES: z.coerce.number().int().min(1).max(2000).default(200),
  DEMO_RESERVED: z.coerce.number().int().min(0).max(500).default(20),
  DEMO_PER_BUCKET: z.coerce.number().int().min(1).max(50).default(3),
  DEMO_PER_BUCKET_HOUR: z.coerce.number().int().min(1).max(50).default(3),
  NODE_ENV: z.string().default('development'),
});
export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    // Names only, never values: a bad config must not print secrets.
    const names = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid configuration: ${names}. Copy .env.example to .env.`);
  }
  if (
    parsed.data.DEMO_MODE === 'true' &&
    parsed.data.DEMO_RESERVED >= parsed.data.DEMO_MAX_SANDBOXES
  ) {
    throw new Error(
      'Invalid configuration: DEMO_RESERVED must be smaller than DEMO_MAX_SANDBOXES, or nobody except invitees could start a demo.',
    );
  }
  // A public demo with no way to tell visitors apart would put them all in one bucket: one script could fill every
  // slot (known issues 15, 42, 52). In production the demo therefore needs a proxy that supplies the client address.
  if (
    parsed.data.NODE_ENV === 'production' &&
    parsed.data.DEMO_MODE === 'true' &&
    parsed.data.TRUSTED_PROXY !== 'true'
  ) {
    throw new Error(
      'Invalid configuration: DEMO_MODE=true in production needs TRUSTED_PROXY=true, so each visitor has an address for the per-client limits.',
    );
  }
  if (parsed.data.NODE_ENV === 'production' && parsed.data.APP_SECRET === DEV_SECRET) {
    throw new Error(
      'APP_SECRET is still the development value. Set a real secret before running in production.',
    );
  }
  return parsed.data;
}
