import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types';
import { fnv1a64 } from '@rbd/core';
import { z } from 'zod';
import { type AuditEntry, auditStatement, effectiveVisibility, ifAudited, type OnlyIf } from './db.js';
import { ApiError } from './http.js';
import type { EphemeralRulesetRow, GitHubLinkRow, RulesetRow } from './types.js';

/*
 * Settings that several people may change at the same time. Everybody who manages them gets a version of the
 * settings with them, and quotes it when saving. It is made from the settings themselves, so nothing that
 * changes them, whichever way, can forget to count it up. A publication leaves it as it is.
 */

const hash = (...values: unknown[]): string => fnv1a64(JSON.stringify(values));

/** The name and description have their own part: publications change them, and few settings depend on them. */
const textsHash = (row: Pick<RulesetRow, 'name_json' | 'description_json'>) => hash(row.name_json, row.description_json);

export const rulesetSettingsVersion = (row: RulesetRow): string =>
  `${hash(effectiveVisibility(row), row.is_listed, row.lifecycle_mode, row.ends_at, row.archived_at)}.${textsHash(row)}`;

export const eventSettingsVersion = (row: EphemeralRulesetRow): string =>
  `${hash(effectiveVisibility(row), row.ends_at, row.archived_at)}.${textsHash(row)}`;

export const linkSettingsVersion = (row: GitHubLinkRow): string =>
  hash(row.id, row.sync_mode, row.publish_mode, row.enabled);

/** Part of every settings request. Only one that withdraws something may leave it out. */
export const expectedSettings = { expectedSettingsVersion: z.string().max(64).optional() };

const settingsChanged = () =>
  new ApiError(409, 'settings_changed', 'The settings changed meanwhile; look at the current ones and save again');

/** Refuses a change that was made for other settings than the current ones. */
export function requireSameSettings(current: string, expected: string | undefined, { texts = false } = {}): void {
  if (expected === undefined) return;
  const compared = (version: string) => (texts ? version : version.split('.')[0]);
  if (compared(current) !== compared(expected)) throw settingsChanged();
}

/** Without the version nobody can tell whether the change would undo somebody else's. */
export function requireSettingsVersion(expected: string | undefined): void {
  if (expected !== undefined) return;
  throw new ApiError(
    428,
    'settings_version_required',
    'Reload the page before you change these settings: expectedSettingsVersion must name the settings that you saw',
  );
}

/**
 * Runs one attempt after the other, each from the row as it is by then, until one is written. An attempt that
 * names the settings it was made for is refused by the next check, so only withdrawals are ever applied anew.
 */
export async function untilWritten<T>(attempt: () => Promise<T | null>): Promise<T> {
  for (let n = 0; n < 5; n += 1) {
    const written = await attempt();
    if (written) return written;
  }
  throw settingsChanged();
}

/**
 * Writes in one transaction, but only while the compared columns still hold what `row` was read with.
 * The first statement returns the new row; all of them, and the audit entry, do nothing otherwise.
 */
export async function writeIfUnchanged<Row extends { id: string }>(
  db: D1Database,
  table: 'rulesets' | 'ephemeral_rulesets' | 'github_project_links',
  row: Row,
  compared: readonly (keyof Row & string)[],
  audit: AuditEntry,
  statements: (onlyIf: OnlyIf) => D1PreparedStatement[],
): Promise<Row | null> {
  const auditId = crypto.randomUUID();
  const [, updated] = await db.batch<Row>([
    auditStatement(
      db,
      { ...audit, id: auditId },
      {
        sql: `SELECT 1 FROM ${table} WHERE id = ?8${compared.map((column, i) => ` AND ${column} IS ?${i + 9}`).join('')}`,
        params: [row.id, ...compared.map((column) => row[column])],
      },
    ),
    ...statements(ifAudited(auditId)),
  ]);
  return updated!.results[0] ?? null;
}

/** An update of the given columns alone. */
export function updateColumns<Row extends { id: string }>(
  db: D1Database,
  table: 'rulesets' | 'ephemeral_rulesets',
  id: string,
  values: Partial<Row>,
  onlyIf: OnlyIf,
): D1PreparedStatement {
  const columns = Object.entries(values);
  return db
    .prepare(
      `UPDATE ${table} SET ${columns.map(([column], i) => `${column} = ?${i + 2}`).join(', ')}
       WHERE id = ?1 AND EXISTS (${onlyIf.sql(columns.length + 2)}) RETURNING *`,
    )
    .bind(id, ...columns.map(([, value]) => value), ...onlyIf.params);
}
