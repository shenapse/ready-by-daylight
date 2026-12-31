import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ProjectMcpPanel } from '../src/components/ProjectMcpPanel.js';
import { formatMessage, I18nProvider } from '../src/i18n/index.js';
import type { ProjectDetail } from '../src/lib/types.js';

vi.mock('../src/lib/context', () => ({ useApp: () => ({ showToast: vi.fn() }) }));

const show = (project: object) =>
  renderToStaticMarkup(
    createElement(
      I18nProvider,
      { initialLocale: 'en' } as never,
      createElement(ProjectMcpPanel, { project: { id: 'p', slug: 'cup', management: 'rbd', ...project } as ProjectDetail, canConnect: true }),
    ),
  );

describe('connecting agents to a shared personal project', () => {
  const note = formatMessage('en', 'organizer.mcp.ownerSuspendedNote').replaceAll("'", '&#x27;');

  it('offers reading only while its owner is suspended', () => {
    const html = show({ owner: { kind: 'personal', suspended: true } });
    expect(html).toContain(note);
    expect(html).toMatch(/<option value="edit" disabled=""/);
    expect(html).toMatch(/<option value="read" selected=""/);
  });

  it('offers editing otherwise', () => {
    for (const owner of [{ kind: 'personal' }, { kind: 'personal', suspended: false }]) {
      const html = show({ owner });
      expect(html).not.toContain(note);
      expect(html).toMatch(/<option value="edit" selected=""/);
    }
  });
});
