import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { normalizeParams } from '../core/db.js';

/**
 * Node.js 24 native node:sqlite DatabaseSync adapter implementing DbAdapter.
 */
export class NodeSqliteAdapter {
  constructor(dbPath = './data/chatx.db') {
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
  }

  runMigrations(migrationsDir) {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS _schema_migrations (
        filename TEXT PRIMARY KEY,
        applied_at INTEGER NOT NULL
      );
    `);

    const files = fs
      .readdirSync(migrationsDir)
      .filter((f) => f.endsWith('.sql'))
      .sort();

    for (const file of files) {
      const applied = this.db
        .prepare('SELECT 1 AS ok FROM _schema_migrations WHERE filename = ?')
        .get(file);
      if (applied) continue;

      const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
      this.db.exec('BEGIN IMMEDIATE;');
      try {
        this.db.exec(sql);
        this.db
          .prepare('INSERT INTO _schema_migrations (filename, applied_at) VALUES (?, ?)')
          .run(file, Date.now());
        this.db.exec('COMMIT;');
      } catch (err) {
        try {
          this.db.exec('ROLLBACK;');
        } catch {
          // ignore
        }
        throw err;
      }
    }
  }

  async queryAll(sql, params = []) {
    const stmt = this.db.prepare(sql);
    return stmt.all(...normalizeParams(params));
  }

  async queryOne(sql, params = []) {
    const stmt = this.db.prepare(sql);
    const row = stmt.get(...normalizeParams(params));
    return row === undefined ? null : row;
  }

  async execute(sql, params = []) {
    const stmt = this.db.prepare(sql);
    const res = stmt.run(...normalizeParams(params));
    return {
      changes: Number(res.changes || 0),
      lastRowId: res.lastInsertRowid,
    };
  }

  async atomicBatch(statements) {
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const results = [];
      for (const s of statements) {
        const stmt = this.db.prepare(s.sql);
        const res = stmt.run(...normalizeParams(s.params || []));
        results.push({ changes: Number(res.changes || 0) });
      }
      this.db.exec('COMMIT;');
      return results;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK;');
      } catch {
        // ignore
      }
      throw err;
    }
  }

  close() {
    this.db.close();
  }
}
