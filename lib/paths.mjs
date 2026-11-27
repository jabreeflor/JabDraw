// Where jdraw keeps boards, media and run logs. One jdraw serves every project,
// so this lives outside any repo by default. Override with JDRAW_DATA.
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export const DATA_DIR = resolve(process.env.JDRAW_DATA || join(homedir(), '.jdraw'));
export const ASSET_DIR = join(DATA_DIR, 'assets');
export const TASK_LOG_DIR = join(DATA_DIR, 'tasks');
export const SERVER_LOG = join(DATA_DIR, 'server.log');
export const SETTINGS_FILE = join(DATA_DIR, 'settings.json');
