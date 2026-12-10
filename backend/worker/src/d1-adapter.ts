import { normalizeParams } from '../../core/db.js';

/**
 * Cloudflare D1Database adapter implementing ChatX's shared DbAdapter contract.
 */
export class D1Adapter {
  private readonly db: D1Database;

  constructor(db: D1Database) {
    this.db = db;
  }

  async queryAll(sql: string, params: unknown[] = []): Promise<Record<string, unknown>[]> {
    const stmt = this.db.prepare(sql).bind(...normalizeParams(params));
    const res = await stmt.all<Record<string, unknown>>();
    return res.results || [];
  }

  async queryOne(sql: string, params: unknown[] = []): Promise<Record<string, unknown> | null> {
    const stmt = this.db.prepare(sql).bind(...normalizeParams(params));
    const row = await stmt.first<Record<string, unknown>>();
    return row ?? null;
  }

  async execute(sql: string, params: unknown[] = []): Promise<{ changes: number }> {
    const stmt = this.db.prepare(sql).bind(...normalizeParams(params));
    const res = await stmt.run();
    return { changes: Number(res.meta?.changes || 0) };
  }

  async atomicBatch(statements: Array<{ sql: string; params?: unknown[] }>): Promise<Array<{ changes: number }>> {
    const prepared = statements.map((s) => this.db.prepare(s.sql).bind(...normalizeParams(s.params || [])));
    const results = await this.db.batch(prepared);
    return results.map((r) => ({ changes: Number(r.meta?.changes || 0) }));
  }
}
