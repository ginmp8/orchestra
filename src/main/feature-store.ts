// PLACEHOLDER for #1045's store (frozen interface v1): only `openFeatureStore`. CONNECT replaces this file with #1045's.
import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { loadDatabaseCtor } from './bus-binding.ts';

export function openFeatureStore(home: string): Database {
  fs.mkdirSync(home, { recursive: true });
  const db = new (loadDatabaseCtor())(path.join(home, 'features.sqlite')) as Database;
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 200');
  return db;
}
