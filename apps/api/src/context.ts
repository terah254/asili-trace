import type { Config } from './config.js';
import type { Db } from './db.js';
import type { Privacy } from './privacy.js';

/** Dependencies shared by all routes. */
export interface AppContext {
  readonly config: Config;
  readonly db: Db;
  readonly privacy: Privacy;
}
