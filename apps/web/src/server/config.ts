import { z } from 'zod';

const DEV_SECRET = 'dev-only-secret-change-me-0123456789abcdef';

const schema = z.object({
  DATABASE_URL_APP: z.string().min(1),
  APP_SECRET: z.string().min(32, 'APP_SECRET must be at least 32 characters'),
  APP_URL: z.string().url().default('http://localhost:3000'),
  NOTIFY_MODE: z.literal('fake').default('fake'),
  // Set to 'true' only when a proxy you control sits in front and overwrites X-Forwarded-For.
  TRUSTED_PROXY: z.enum(['true', 'false']).default('false'),
  // Plate photos: encrypted files in this folder, and the optional reader service (ADR-007, FR-26 to FR-28).
  IMAGE_DIR: z.string().default('.local/images'),
  READER_URL: z.string().url().default('http://127.0.0.1:8090'),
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
  if (parsed.data.NODE_ENV === 'production' && parsed.data.APP_SECRET === DEV_SECRET) {
    throw new Error(
      'APP_SECRET is still the development value. Set a real secret before running in production.',
    );
  }
  return parsed.data;
}
