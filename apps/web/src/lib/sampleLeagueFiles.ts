import type { BalancingFileMap } from '@rbd/core';

// Bundled at build time so the demo sandbox works without any server. Loaded through a dynamic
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
