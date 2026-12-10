/**
 * Runtime-agnostic SQL database abstraction implemented by:
 *  - NodeSqliteAdapter (node:sqlite DatabaseSync)
 *  - D1Adapter (Cloudflare D1Database)
 */

/**
 * @typedef {Object} SqlStatement
 * @property {string} sql
 * @property {unknown[]} [params]
 */

/**
 * @typedef {Object} DbAdapter
 * @property {(sql: string, params?: unknown[]) => Promise<Record<string, any>[]>} queryAll
 * @property {(sql: string, params?: unknown[]) => Promise<Record<string, any> | null>} queryOne
 * @property {(sql: string, params?: unknown[]) => Promise<{ changes: number, lastRowId?: number | bigint }>} execute
 * @property {(statements: SqlStatement[]) => Promise<{ changes: number }[]>} atomicBatch
 */

/**
 * Normalizes JS values for SQLite bindings (booleans -> 0/1, undefined -> null).
 * @param {unknown[]} params
 * @returns {unknown[]}
 */
export function normalizeParams(params = []) {
  return params.map((v) => {
    if (v === undefined) return null;
    if (typeof v === 'boolean') return v ? 1 : 0;
    return v;
  });
}
