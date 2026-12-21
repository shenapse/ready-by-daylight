import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applyDemoChanges,
  applyDemoChangesAsync,
  createDemoWorkspace,
  DEMO_MAX_FILE_BYTES,
  DemoCompileTimeoutError,
  DemoSizeLimitError,
  demoOverrides,
  demoSandboxState,
  isDemoPath,
  loadSampleLeague,
  restoreDemoWorkspace,
  snapshotDemoBaseline,
  storeDemoOverrides,
  updateDemoFile,
} from '../src/lib/demoSandbox.js';

const NURSE = 'killers/the_nurse.yaml';

describe('demo sandbox', () => {
  it('bundles the sample league and compiles it without errors', async () => {
    const sample = await loadSampleLeague();
    expect(Object.keys(sample)).toContain('manifest.yaml');
    expect(Object.keys(sample)).toContain(NURSE);

    const state = demoSandboxState(createDemoWorkspace(sample));
    expect(state.ok).toBe(true);
    expect(state.ruleset?.killers.the_nurse).toBeDefined();
    expect(state.diff?.hasChanges).toBe(false);
  });

  it('demonstrates pool, combination and team limits in the bundled league', async () => {
    const state = demoSandboxState(createDemoWorkspace(await loadSampleLeague()));
    expect(state.diagnostics).toEqual([]);
    const { killers, pool } = state.ruleset!;
    expect(pool.untilChapter).toBe('chapter_34');
    expect(killers.the_ghoul!.status).toBe('allowed');
    expect(killers.the_ghoul!.rules.killer_power_addons.outOfPool.length).toBeGreaterThan(0);
    const pair = { perks: ['bond', 'kindred'] };
    expect(killers.the_oni!.survivorTeamCombos).toContainEqual(expect.objectContaining(pair));
    expect(killers.the_ghoul!.survivorTeamCombos).not.toContainEqual(expect.objectContaining(pair));
    const copies = (slug: string) => {
      const limits = killers[slug]!.teamConstraints;
      return limits.perkRepetitionOverrides.borrowed_time ?? limits.maxPerkRepetition;
    };
    expect(copies('the_oni')).toBe(2);
    expect(copies('the_trapper')).toBe(1);
  });

  it('diffs edits against the sample and snapshots a new baseline', async () => {
    const sample = await loadSampleLeague();
    const edited = sample[NURSE]!.replace('flashlight: 1', 'flashlight: 0');
    expect(edited).not.toBe(sample[NURSE]);

    const workspace = updateDemoFile(createDemoWorkspace(sample), NURSE, edited);
    expect(demoOverrides(workspace)).toEqual({ [NURSE]: edited });
    expect(demoSandboxState(workspace).diff?.hasChanges).toBe(true);

    const snapshotted = snapshotDemoBaseline(workspace);
    expect(demoSandboxState(snapshotted).diff?.hasChanges).toBe(false);
    expect(snapshotted.snapshotAt).not.toBeNull();
  });

  it('keeps the last good ruleset while a file has errors', async () => {
    const sample = await loadSampleLeague();
    const broken = updateDemoFile(createDemoWorkspace(sample), NURSE, 'killer: [unclosed');
    const state = demoSandboxState(broken);

    expect(state.ok).toBe(false);
    expect(state.diagnostics.some((d) => d.severity === 'error' && d.file === NURSE)).toBe(true);
    expect(state.ruleset).not.toBeNull();
  });

  it('restores stored edits and ignores paths the sample does not have', async () => {
    const sample = await loadSampleLeague();
    const edited = `${sample[NURSE]}\n# note\n`;
    const workspace = createDemoWorkspace(sample, { [NURSE]: edited, 'killers/unknown.yaml': 'x' });

    expect(workspace.files[NURSE]).toBe(edited);
    expect(workspace.files).not.toHaveProperty('killers/unknown.yaml');
    expect(updateDemoFile(workspace, 'killers/unknown.yaml', 'x')).toBe(workspace);
  });

  it('creates killer files for catalog killers only, within the size limits', async () => {
    const sample = await loadSampleLeague();
    const OTHER = 'killers/the_huntress.yaml';
    expect(sample).not.toHaveProperty(OTHER);
    expect(isDemoPath(sample, OTHER)).toBe(true);
    for (const path of ['killers/unknown.yaml', 'killers/__proto__.yaml', 'killers/../general.yaml', 'tiers/new.yaml', 'notes.yaml', 'killers/the_huntress.yml']) {
      expect(isDemoPath(sample, path)).toBe(false);
    }

    const content = 'killer: the_huntress\nsurvivor:\n  perks:\n    blacklist: [lithe]\n';
    const workspace = updateDemoFile(createDemoWorkspace(sample), OTHER, content);
    expect(demoOverrides(workspace)).toEqual({ [OTHER]: content });
    expect(demoSandboxState(workspace).ruleset?.killers.the_huntress?.rules.survivor_perks.banned).toContain('lithe');
    // Stored edits restore the new file too.
    const restored = await restoreDemoWorkspace(sample, demoOverrides(workspace));
    expect(restored.workspace.files[OTHER]).toBe(content);

    await expect(
      applyDemoChangesAsync(createDemoWorkspace(sample), { [OTHER]: 'x'.repeat(DEMO_MAX_FILE_BYTES + 1) }),
    ).rejects.toBeInstanceOf(DemoSizeLimitError);
  });

  it('applies several drafts with one compile and skips unchanged or unknown files', async () => {
    const sample = await loadSampleLeague();
    const workspace = createDemoWorkspace(sample);
    expect(applyDemoChanges(workspace, { [NURSE]: sample[NURSE]!, 'nope.yaml': 'x' })).toBe(workspace);

    const general = 'general.yaml';
    const applied = applyDemoChanges(workspace, {
      [NURSE]: `${sample[NURSE]}\n# a\n`,
      [general]: `${sample[general]}\n# b\n`,
    });
    expect(Object.keys(demoOverrides(applied)).sort()).toEqual([general, NURSE].sort());
    expect(demoSandboxState(applied).ok).toBe(true);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('restores stored edits asynchronously and falls back on timeout, error, or oversized input', async () => {
    const sample = await loadSampleLeague();
    const edited = `${sample[NURSE]}\n# ok\n`;

    const ok = await restoreDemoWorkspace(sample, { [NURSE]: edited });
    expect(ok.restoreIssue).toBeNull();
    expect(ok.workspace.files[NURSE]).toBe(edited);

    let calls = 0;
    const timeoutRunner = async (files: typeof sample) => {
      calls += 1;
      if (calls === 1) return createDemoWorkspace(files).compileResult;
      throw new DemoCompileTimeoutError(10);
    };
    const timedOut = await restoreDemoWorkspace(sample, { [NURSE]: edited }, timeoutRunner, 10);
    expect(timedOut.restoreIssue).toBe('timeout');
    expect(timedOut.workspace.files[NURSE]).toBe(sample[NURSE]);

    calls = 0;
    const failRunner = async (files: typeof sample) => {
      calls += 1;
      if (calls === 1) return createDemoWorkspace(files).compileResult;
      throw new Error('boom');
    };
    const failed = await restoreDemoWorkspace(sample, { [NURSE]: edited }, failRunner);
    expect(failed.restoreIssue).toBe('failed');
    expect(failed.workspace.files[NURSE]).toBe(sample[NURSE]);

    const oversized = await restoreDemoWorkspace(sample, {
      [NURSE]: 'x'.repeat(DEMO_MAX_FILE_BYTES + 1),
    });
    expect(oversized.restoreIssue).toBe('oversized');
    expect(oversized.workspace.files[NURSE]).toBe(sample[NURSE]);
  });

  it('applies changes asynchronously and rejects oversized or timed-out compiles', async () => {
    const sample = await loadSampleLeague();
    const workspace = createDemoWorkspace(sample);

    const updated = await applyDemoChangesAsync(workspace, { [NURSE]: `${sample[NURSE]}\n# a\n` });
    expect(demoOverrides(updated)).toHaveProperty(NURSE);

    await expect(
      applyDemoChangesAsync(workspace, { [NURSE]: 'x'.repeat(DEMO_MAX_FILE_BYTES + 1) }),
    ).rejects.toBeInstanceOf(DemoSizeLimitError);

    await expect(
      applyDemoChangesAsync(
        workspace,
        { [NURSE]: `${sample[NURSE]}\n# b\n` },
        async () => {
          throw new DemoCompileTimeoutError(10);
        },
        10,
      ),
    ).rejects.toBeInstanceOf(DemoCompileTimeoutError);
  });

  it('reports localStorage quota errors instead of swallowing them', () => {
    const quotaError = Object.assign(new Error('quota exceeded'), { name: 'QuotaExceededError' });
    vi.stubGlobal('window', {
      localStorage: {
        setItem: () => {
          throw quotaError;
        },
        removeItem: () => undefined,
      },
    });
    expect(storeDemoOverrides({ [NURSE]: 'x' })).toEqual({
      ok: false,
      reason: 'quota_exceeded',
    });
    expect(storeDemoOverrides({})).toEqual({ ok: true });
  });
});
