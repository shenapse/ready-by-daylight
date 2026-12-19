import { readdirSync, readFileSync } from 'node:fs';
import type { DatabaseSync as DatabaseSyncType, SQLInputValue } from 'node:sqlite';
import type { D1Database, R2Bucket } from '@cloudflare/workers-types';

// Vite does not recognize `node:sqlite` as a built-in, so a normal import would fail under Vitest.
const { DatabaseSync } = process.getBuiltinModule('node:sqlite');

const MIGRATIONS = new URL('../migrations/', import.meta.url);

class Statement {
  constructor(
    private readonly db: DatabaseSyncType,
    private readonly sql: string,
    private readonly params: SQLInputValue[] = [],
  ) {}

  bind(...params: unknown[]): Statement {
    // D1 rejects `undefined` too.
    if (params.includes(undefined)) throw new Error(`Cannot bind undefined: ${this.sql}`);
    return new Statement(this.db, this.sql, params as SQLInputValue[]);
  }

  execute() {
    const statement = this.db.prepare(this.sql);
    // node:sqlite returns rows without a prototype; D1 returns plain objects.
    const results = statement.all(...this.params).map((row) => ({ ...row }));
    return { success: true, results, meta: {} };
  }

  async all() {
    return this.execute();
  }

  async run() {
    return this.execute();
  }

  async first(column?: string): Promise<unknown> {
    const row = this.execute().results[0] as Record<string, unknown> | undefined;
    if (!row) return null;
    return column === undefined ? row : row[column];
  }
}

/** A D1 stand-in that runs the real migrations and real SQL on in-memory SQLite. */
export function createD1() {
  const sqlite = new DatabaseSync(':memory:');
  for (const name of readdirSync(MIGRATIONS).sort()) {
    sqlite.exec(readFileSync(new URL(name, MIGRATIONS), 'utf8'));
  }
  const d1 = {
    prepare: (sql: string) => new Statement(sqlite, sql),
    async batch(statements: Statement[]) {
      sqlite.exec('BEGIN');
      try {
        const results = statements.map((statement) => statement.execute());
        sqlite.exec('COMMIT');
        return results;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
  };
  return { sqlite, DB: d1 as unknown as D1Database };
}

export function createR2() {
  const objects = new Map<string, Uint8Array<ArrayBuffer>>();
  const bucket = {
    async put(key: string, value: string | Uint8Array) {
      objects.set(
        key,
        typeof value === 'string' ? new TextEncoder().encode(value) : new Uint8Array(value),
      );
    },
    async get(key: string) {
      const bytes = objects.get(key);
      if (!bytes) return null;
      return {
        arrayBuffer: async () => bytes.slice().buffer,
        json: async () => JSON.parse(new TextDecoder().decode(bytes)) as unknown,
      };
    },
    async delete(keys: string | string[]) {
      for (const key of [keys].flat()) objects.delete(key);
    },
  };
  return { objects, STORAGE: bucket as unknown as R2Bucket };
}
