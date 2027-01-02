import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ProjectHistoryList } from '../src/components/ProjectHistory.js';
import { formatMessage, I18nProvider } from '../src/i18n/index.js';
import type { HistorySnapshot, ProjectDetail, SnapshotId } from '../src/lib/types.js';

vi.mock('@tanstack/react-router', async () => {
  const { createElement: create } = await import('react');
  return { Link: ({ search, children }: { search: object; children?: React.ReactNode }) => create('a', { href: JSON.stringify(search) }, children) };
});

const text = (key: string, params?: Record<string, string | number>) => formatMessage('en', key, params);
const id = (revision: number): SnapshotId => `00000000-0000-4000-8000-${String(revision).padStart(12, '0')}`;
const version = (revision: number, overrides: Partial<HistorySnapshot> = {}): HistorySnapshot => ({
  id: id(revision), revision, valid: true, errorCount: 0, warningCount: 0, fileCount: 3, via: 'upload', label: null, createdAt: 0,
  createdBy: { username: 'ann', displayName: null }, ...overrides,
});
const project = (overrides: object = {}) =>
  ({
    id: 'p1', owner: { kind: 'personal' }, isGuest: false, management: 'rbd',
    source: { id: id(4) }, good: { id: id(4) }, previousGood: { id: id(3) }, baseline: { id: id(1) }, ...overrides,
  }) as unknown as ProjectDetail;
const nothing = () => undefined;

/** The rows of the list, by revision, newest first. */
function rows(of: ProjectDetail, snapshots = [4, 3, 2, 1].map((revision) => version(revision))) {
  const html = renderToStaticMarkup(
    createElement(I18nProvider, null, createElement(ProjectHistoryList, {
      project: of, snapshots, busy: false, canAuthor: true, compared: null, onCompare: nothing, onRestore: nothing, onBaseline: nothing, onDelete: async () => true,
    })),
  );
  return { html, list: html.split('<li ').slice(1).map((row) => row.split('</li>')[0]!) };
}
const having = (list: string[], label: string) => list.flatMap((row, index) => (row.includes(`${label}</span></button>`) ? [4 - index] : []));

describe('the history on the project page', () => {
  it('says what each version is, and offers what can be done with it', () => {
    const { list } = rows(project());
    expect(list[0]).toContain(text('workspace.snapshot.source'));
    expect(list[1]).toContain(text('workspace.snapshot.previous_good'));
    expect(list[3]).toContain(text('workspace.snapshot.baseline'));
    expect(list.every((row) => row.includes('ann'))).toBe(true);
    expect(having(list, text('workspace.compare.heading'))).toEqual([3, 2, 1]);
    expect(having(list, text('workspace.restore'))).toEqual([3, 2, 1]);
    expect(having(list, text('workspace.useAsBaseline'))).toEqual([4, 3, 2]);
    expect(having(list, text('workspace.history.delete'))).toEqual([2]);
  });

  it('offers deletion to those who manage the project, and only while it is managed here', () => {
    const deletable = (overrides: object) => having(rows(project(overrides)).list, text('workspace.history.delete'));
    const org = (role: string) => ({ owner: { kind: 'org', role } });
    expect([deletable(org('owner')), deletable(org('admin'))]).toEqual([[2], [2]]);
    for (const overrides of [org('editor'), { isGuest: true }, { management: 'github' }]) expect(deletable(overrides)).toEqual([]);
    expect(having(rows(project({ management: 'github' })).list, text('workspace.restore'))).toEqual([]);
  });

  it('names the revision that was restored, and shortens a long history', () => {
    const { html, list } = rows(project(), Array.from({ length: 12 }, (_, i) => version(12 - i, { via: 'restore', label: i === 0 ? '#3' : 'good' })));
    expect(list).toHaveLength(10);
    expect(list[0]).toContain('#3');
    expect(list[1]).not.toContain('good');
    expect(html).toContain(text('review.showAll', { count: 12 }));
  });
});
