import type { BalancingFileMap } from '@rbd/core';
import generalAfterMcpEdit from './mcpExample/general.yaml?raw';
import tier5AfterMcpEdit from './mcpExample/tier-5.yaml?raw';

// Bundled at build time so the review demo works without any server. Loaded through a dynamic
// import (see demoSandbox.ts), so visitors who never open the sandbox do not download it.
const PREFIX = '../../../../examples/sample-league/';

const modules = import.meta.glob<string>('../../../../examples/sample-league/**/*.{yaml,yml,md}', {
  query: '?raw',
  import: 'default',
  eager: true,
});

export const SAMPLE_LEAGUE_FILES: Readonly<BalancingFileMap> = Object.freeze(
  Object.fromEntries(
    Object.entries(modules)
      .map(([path, content]) => [path.slice(PREFIX.length), content] as const)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  ),
);

/**
 * The files the example MCP edit changes, as the MCP tools write them. A test applies the tools to
 * the sample and compares, so a change to the sample's general.yaml or groups/tier-5.yaml must be
 * repeated here.
 */
export const MCP_EXAMPLE_FILES: Readonly<BalancingFileMap> = Object.freeze({
  'general.yaml': generalAfterMcpEdit,
  'groups/tier-5.yaml': tier5AfterMcpEdit,
});
