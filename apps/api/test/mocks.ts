import { readdirSync, readFileSync } from 'node:fs';
import type { DatabaseSync as DatabaseSyncType, SQLInputValue } from 'node:sqlite';
import type { D1Database, R2Bucket } from '@cloudflare/workers-types';
import { eventSettingsVersion, linkSettingsVersion, rulesetSettingsVersion } from '../src/settings.js';
import type { EphemeralRulesetRow, GitHubLinkRow, RulesetRow } from '../src/types.js';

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

/**
 * Makes `change` happen between a request's read of D1 and its following read of an R2 object whose key
 * starts with `prefix`, for the first `times` of them. `change` itself uses the storage as it is.
 * `reads` counts those reads until `restore`.
 */
export function beforeStorageReads(
  env: { STORAGE: R2Bucket },
  change: (read: number) => Promise<unknown>,
  { times = 1, prefix = 'ephemeral/' }: { times?: number; prefix?: string } = {},
) {
  const storage = env.STORAGE;
  const race = {
    reads: 0,
    restore: () => {
      env.STORAGE = storage;
    },
  };
  const racing = {
    ...storage,
    get: async (key: string) => {
      if (!key.startsWith(prefix)) return storage.get(key);
      race.reads += 1;
      if (race.reads <= times) {
        env.STORAGE = storage;
        await change(race.reads);
        env.STORAGE = racing;
      }
      return storage.get(key);
    },
  } as unknown as R2Bucket;
  env.STORAGE = racing;
  return race;
}

/**
 * The body of a request as a page sends it that has just loaded the settings: with their current version.
 * A body that names a version itself, even `undefined`, stays as it is, and so does every other request.
 */
export function asFreshPage(sqlite: DatabaseSyncType, method: string, path: string, body: unknown): unknown {
  if (method !== 'PATCH' || typeof body !== 'object' || body === null || 'expectedSettingsVersion' in body) return body;
  const find = <T>(sql: string, ...params: string[]) => sqlite.prepare(sql).get(...params) as T | undefined;
  const [, org, slug] = /^\/api\/orgs\/([^/]+)\/rulesets\/([^/]+)\/settings$/.exec(path) ?? [];
  const [, event] = /^\/api\/events\/([^/]+)\/settings$/.exec(path) ?? [];
  const [, project] = /^\/api\/projects\/([^/]+)\/github$/.exec(path) ?? [];
  const ruleset = org && find<RulesetRow>('SELECT r.* FROM rulesets r JOIN organizations o ON o.id = r.org_id WHERE o.slug = ? AND r.slug = ?', org, slug!);
  const row = event && find<EphemeralRulesetRow>('SELECT * FROM ephemeral_rulesets WHERE id = ?', event);
  const link = project && find<GitHubLinkRow>('SELECT * FROM github_project_links WHERE project_id = ? AND deleted_at IS NULL', project);
  const version = ruleset ? rulesetSettingsVersion(ruleset) : row ? eventSettingsVersion(row) : link ? linkSettingsVersion(link) : undefined;
  return version === undefined ? body : { ...body, expectedSettingsVersion: version };
}
