import { clearLocalLimits } from '../packages/db/src/dev-admin';

/** Runs once, after the web server is up (so the database is migrated) and before the first test. */
export default (): Promise<void> => clearLocalLimits(process.env.DATABASE_URL_ADMIN);
