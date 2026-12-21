import { describe, expect, it } from 'vitest';
import {
  applyDemoChanges,
  createDemoWorkspace,
  demoOverrides,
  demoSandboxState,
  loadSampleLeague,
  snapshotDemoBaseline,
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
});
