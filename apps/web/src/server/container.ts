import 'server-only';
import { createDb, type Db } from '@gatebay/db';
import { AuthService } from './auth/service';
import { loadConfig, type Config } from './config';
import { DirectoryService } from './directory';
import { FleetService } from './fleet';
import { GateService } from './gate';
import { BuildingService } from './building';
import { RequestService } from './requests';
import { PassService } from './passes';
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
  directory: DirectoryService;
}

// One set of services per server process. The global survives hot reloads in development.
const g = globalThis as { __gatebay?: Services };

export function services(): Services {
  if (!g.__gatebay) {
    const config = loadConfig();
    const db = createDb(config.DATABASE_URL_APP);
    const mailer = createMailer(config.NOTIFY_MODE, config.NODE_ENV !== 'production');
    g.__gatebay = {
      config,
      db,
      mailer,
      auth: new AuthService({ db, config, mailer }),
      fleet: new FleetService(db),
      gate: new GateService(db),
      building: new BuildingService(db),
      requests: new RequestService(db, config.APP_URL),
      passes: new PassService(db, config.APP_SECRET, config.APP_URL),
      directory: new DirectoryService(db),
    };
  }
  return g.__gatebay;
}
