import 'server-only';
import { EncryptedFileStore, createDb, type Db } from '@gatebay/db';
import { AuthService } from './auth/service';
import { loadConfig, type Config } from './config';
import { DirectoryService } from './directory';
import { FleetService } from './fleet';
import { GateService } from './gate';
import { BuildingService } from './building';
import { RequestService } from './requests';
import { PassService } from './passes';
import { PlateService } from './plates';
import { PlatformService } from './platform';
import { HttpPlateReader } from './reader';
import { DemoService } from './demo';
import { createMailer, type FakeMailer } from './mail';

export interface Services {
  config: Config;
  db: Db;
  mailer: FakeMailer;
  auth: AuthService;
  fleet: FleetService;
  gate: GateService;
  building: BuildingService;
  requests: RequestService;
  passes: PassService;
  plates: PlateService;
  directory: DirectoryService;
  demo: DemoService;
  platform: PlatformService;
}

// One set of services per server process. The global survives hot reloads in development.
const g = globalThis as { __gatebay?: Services };

export function services(): Services {
  if (!g.__gatebay) {
    const config = loadConfig();
    const db = createDb(config.DATABASE_URL_APP, { limitSecret: config.APP_SECRET });
    const mailer = createMailer(config.NOTIFY_MODE, config.NODE_ENV !== 'production');
    const auth = new AuthService({ db, config, mailer });
    g.__gatebay = {
      config,
      db,
      mailer,
      auth,
      demo: new DemoService(db, auth, config),
      fleet: new FleetService(db),
      gate: new GateService(db),
      building: new BuildingService(db),
      requests: new RequestService(db, config.APP_URL),
      passes: new PassService(db, config.APP_SECRET, config.APP_URL),
      plates: new PlateService(
        db,
        new EncryptedFileStore(config.IMAGE_DIR, config.APP_SECRET, config.APP_SECRET_PREVIOUS),
        new HttpPlateReader(
          config.READER_URL,
          config.READER_TIMEOUT_MS,
          fetch,
          config.READER_SECRET,
        ),
      ),
      directory: new DirectoryService(db),
      platform: new PlatformService(db, config.APP_URL),
    };
  }
  return g.__gatebay;
}
