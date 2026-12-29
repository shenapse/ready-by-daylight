import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { getCatalog } from '@rbd/catalog';
import { type BuildViolation, type RuleLayer, validateBuild } from '@rbd/core';
import { formatMessage, UI_LOCALES } from '../src/i18n/index.js';
import {
  ApiClientError,
  normalizeSandboxState,
  orgDumpUrl,
  publicExportUrl,
  sandboxExportMarkdownUrl,
} from '../src/lib/api.js';
import {
  buildBalancingContext,
  createInitialBuild,
  defaultKillerSlug,
  getDemoRuleset,
  getEntityRuleStatus,
  describeViolationSource,
  getSlotViolations,
  localizeViolation,
  normalizeBuild,
  normalizeRoster,
  replaceDefaultKiller,
  switchBuildMode,
  uint8ArrayToBase64,
  updateRoster,
} from '../src/lib/buildState.js';
import { getRuleKillerSlug } from '../src/lib/loadout.js';

describe('@rbd/web i18n helpers', () => {
  it('formats localized messages with placeholders in English and Japanese', () => {
    expect(
      formatMessage('en', 'crafter.balancing.outdatedWarning', {
        current: 'v1.0.0',
        latest: 'v1.2.0',
      }),
    ).toBe('Pinned to v1.0.0 — newer version v1.2.0 is available.');

    expect(
      formatMessage('ja', 'crafter.balancing.outdatedWarning', {
        current: 'v1.0.0',
        latest: 'v1.2.0',
      }),
    ).toBe('v1.0.0 に固定中 — 最新バージョン v1.2.0 が公開されています。');
  });

  it('falls back gracefully for unknown locales or keys', () => {
    expect(formatMessage('xx', 'nav.crafter')).toBe('Build Crafter');
    expect(formatMessage('en', 'unknown.key.here')).toBe('unknown.key.here');
  });

  it('keeps identical key sets across all registered UI locales', () => {
    const enKeys = Object.keys(UI_LOCALES[0]!.messages).sort();
    for (const loc of UI_LOCALES) {
      expect(Object.keys(loc.messages).sort()).toEqual(enKeys);
    }
  });
});

describe('@rbd/web build state helpers', () => {
  it('starts with a Killer that the rules allow, without touching a build in progress', () => {
    const demo = getDemoRuleset();
    const trapper = demo.killers.the_trapper!;
    const ruleset = { ...demo, killers: { ...demo.killers, the_trapper: { ...trapper, status: 'banned' as const } } };
    expect(defaultKillerSlug(null)).toBe('the_trapper');
    const allowed = defaultKillerSlug(ruleset);
    expect(allowed).not.toBe('the_trapper');
    expect(getEntityRuleStatus(ruleset, 'killers', allowed).status).toBe('allowed');

    const fresh = createInitialBuild('solo_killer');
    expect(replaceDefaultKiller(fresh, 'the_trapper', ruleset)).toMatchObject({ killer: { killerSlug: allowed } });
    expect(replaceDefaultKiller(fresh, 'the_trapper', demo)).toBe(fresh);
    if (fresh.mode !== 'solo_killer') throw new Error('expected solo_killer');
    const started = { ...fresh, killer: { ...fresh.killer, perks: ['corrupt_intervention', null, null, null] } };
    expect(replaceDefaultKiller(started as typeof fresh, 'the_trapper', ruleset)).toBe(started);
  });

  it('opens a saved build with the current slugs of renamed perks', () => {
    const build = createInitialBuild('solo_killer');
    if (build.mode !== 'solo_killer') throw new Error('expected solo_killer');
    build.killer.perks = ['batteries_included', 'eruption', null, null];
    expect(normalizeBuild(build)).toMatchObject({ killer: { perks: ['gaining_steam', 'eruption', null, null] } });
  });

  it('names the event and its edition on the sheet without internal IDs', () => {
    const t = (key: string, params?: Record<string, string | number>) => formatMessage('ja', key, params);
    const context = buildBalancingContext(
      { kind: 'event', eventId: 'abc123', eventName: { en: 'Cup', ja: 'カップ' }, revision: 3 } as Parameters<typeof buildBalancingContext>[0],
      getDemoRuleset(),
      'ja',
      t,
    );
    expect(context).toMatchObject({ orgName: '一時イベント', rulesetName: 'カップ', versionTag: '第 3 版' });
  });

  it('switches build modes while preserving existing killer and survivor slots', () => {
    const soloKiller = createInitialBuild('solo_killer');
    if (soloKiller.mode !== 'solo_killer') throw new Error('expected solo_killer');
    soloKiller.killer.killerSlug = 'the_nurse';
    soloKiller.killer.perks[0] = 'corrupt_intervention';

    const squad = switchBuildMode(soloKiller, 'survivor_squad');
    if (squad.mode !== 'survivor_squad') throw new Error('expected survivor_squad');
    expect(squad.againstKillerSlug).toBe('the_nurse');
    expect(squad.survivors).toHaveLength(4);
    expect(switchBuildMode(squad, 'solo_killer', updateRoster(normalizeRoster(null), soloKiller))).toEqual(soloKiller);

    squad.survivors[0]!.perks[0] = 'dead_hard';
    const soloSurvivor = switchBuildMode(squad, 'solo_survivor');
    expect(soloSurvivor.mode).toBe('solo_survivor');
    if (soloSurvivor.mode !== 'solo_survivor') throw new Error('expected solo_survivor');
    expect(soloSurvivor.againstKillerSlug).toBe('the_nurse');
    expect(soloSurvivor.survivor.perks[0]).toBe('dead_hard');
  });

  it('normalizes sparse perk and addon arrays to fixed slot lengths', () => {
    const normalized = normalizeBuild({
      mode: 'solo_survivor',
      survivor: {
        perks: ['dead_hard'],
        addons: [],
      },
    });
    expect(normalized.mode).toBe('solo_survivor');
    if (normalized.mode === 'solo_survivor') {
      expect(normalized.survivor.perks).toEqual(['dead_hard', null, null, null]);
      expect(normalized.survivor.addons).toEqual([null, null]);
    }
  });

  it('compiles built-in demo ruleset and detects slot violations including related slots', () => {
    const demo = getDemoRuleset();
    expect(demo.kind).toBe('compiled');
    expect(demo.slug).toBe('demo-league');

    const catalog = getCatalog();
    // Starter workspace bans ultra_rare power add-ons and caps perk repetition to 1
    const squad = createInitialBuild('survivor_squad');
    if (squad.mode !== 'survivor_squad') throw new Error('expected survivor_squad');
    squad.survivors[0]!.perks[0] = 'dead_hard';
    squad.survivors[1]!.perks[0] = 'dead_hard';

    const result = validateBuild(squad, demo, catalog, { locale: 'en' });
    expect(result.isValid).toBe(false);
    expect(result.violations.some((v) => v.code === 'perk_repetition_exceeded')).toBe(true);

    const s0Violations = getSlotViolations(result.violations, {
      role: 'survivor',
      survivorIndex: 0,
      slotType: 'perk',
      slotIndex: 0,
    });
    const s1Violations = getSlotViolations(result.violations, {
      role: 'survivor',
      survivorIndex: 1,
      slotType: 'perk',
      slotIndex: 0,
    });
    expect(s0Violations.length).toBeGreaterThan(0);
    expect(s1Violations.length).toBeGreaterThan(0);
  });

  it('names item types and roles in player language', () => {
    const text = (locale: string, code: 'item_type_cap_exceeded' | 'wrong_role', i18nParams: Record<string, string | number>) =>
      localizeViolation((key, params) => formatMessage(locale, key, params), {
        code,
        slotRef: { role: 'survivor', survivorIndex: 0, slotType: 'item' },
        entitySlugs: [],
        i18nKey: `violation.${code}`,
        i18nParams,
        message: '',
      });
    expect(text('en', 'item_type_cap_exceeded', { itemType: 'med_kit', count: 3, limit: 2 })).toBe(
      'Too many items of this type on the team (Med-Kit): 3 equipped, 2 allowed.',
    );
    expect(text('en', 'wrong_role', { entity: 'Enduring', role: 'survivor' })).toBe(
      "Enduring can't be used by a Survivor.",
    );
    expect(text('ja', 'item_type_cap_exceeded', { itemType: 'med_kit', count: 3, limit: 2 })).toContain('医療キット');
  });

  it('names the rules behind a violation without exposing files or comments', () => {
    const build = createInitialBuild('solo_killer', 'the_nurse');
    const demo = getDemoRuleset();
    const ruleset = {
      ...demo,
      groups: [{ ...demo.groups[0]!, slug: 's', name: { en: 'S Tier', ja: 'Sティア' } }],
      killers: { ...demo.killers, the_nurse: { ...demo.killers.the_nurse!, groupSlugs: ['s'] } },
    };
    const source = (layer?: RuleLayer, locale = 'en') => {
      const violation: BuildViolation = {
        code: 'perk_banned',
        slotRef: { role: 'survivor', survivorIndex: 0, slotType: 'perk', slotIndex: 0 },
        entitySlugs: [],
        i18nKey: 'violation.perk_banned',
        i18nParams: {},
        message: '',
        ...(layer && {
          provenance: { status: 'banned' as const, layer, file: layer === 'group' ? 'groups/s.yaml' : 'general.yaml', reason: 'Private' },
        }),
      };
      return describeViolationSource(
        (key, params) => formatMessage(locale, key, params),
        violation,
        ruleset,
        getRuleKillerSlug(build),
        locale,
      );
    };
    expect(source('general')).toBe('General Rules');
    expect(source('group')).toBe('Group Rules (S Tier)');
    expect(source('group', 'ja')).toBe('グループ別ルール（Sティア）');
    expect(source('killer')).toBe('Per-Killer Rules (The Nurse)');
    expect(source()).toBeNull();
  });

  it('resolves entity rule status from the selected killer, not the baseline', () => {
    const demo = getDemoRuleset();
    const addon = Object.values(getCatalog().powerAddons)[0]!;
    const killer = demo.killers[addon.killerSlug]!;
    const ruleset = {
      ...demo,
      killers: {
        ...demo.killers,
        [addon.killerSlug]: {
          ...killer,
          rules: {
            ...killer.rules,
            killer_power_addons: { allowed: [], banned: [addon.slug], outOfPool: [] },
          },
        },
      },
    };
    const status = (killerSlug: string | null) =>
      getEntityRuleStatus(ruleset, 'killer_power_addons', addon.slug, killerSlug).status;
    expect(status(addon.killerSlug)).toBe('banned');
    expect(status(null)).toBe('allowed');
  });

  it('bans items whose type has a limit of 0, even when the item rules allow them', () => {
    const demo = getDemoRuleset();
    const items = Object.values(getCatalog().items);
    const slugs = items.map(({ slug }) => slug);
    const killer = demo.killers.the_demogorgon!;
    const ruleset = {
      ...demo,
      killers: {
        ...demo.killers,
        the_demogorgon: {
          ...killer,
          rules: { ...killer.rules, survivor_items: { allowed: slugs, banned: [], outOfPool: [] } },
          teamConstraints: {
            ...killer.teamConstraints,
            itemTypeCaps: { med_kit: 0, toolbox: 1 },
            provenance: { 'item_type_caps.med_kit': { layer: 'group' as const, file: 'groups/tier-4.yaml' } },
          },
        },
      },
    };
    const status = (slug: string) => getEntityRuleStatus(ruleset, 'survivor_items', slug, 'the_demogorgon');
    expect(status('ranger_med_kit')).toEqual({
      status: 'banned',
      provenance: { status: 'banned', layer: 'group', file: 'groups/tier-4.yaml' },
    });
    expect(status('commodious_toolbox').status).toBe('allowed');
    expect(status('sport_flashlight').status).toBe('allowed');
  });

  it('builds balancing context metadata for Build Sheet PNG export', () => {
    const demo = getDemoRuleset();
    expect(buildBalancingContext({ kind: 'unrestricted' }, null, 'en', (key) => key)).toBeNull();
    const ctx = buildBalancingContext(
      {
        kind: 'public',
        orgSlug: 'dbd-league',
        orgName: 'DBD League',
        rulesetSlug: 'season-1',
        rulesetName: { en: 'Season 1', ja: 'シーズン1' },
        versionTag: 'v1.0.0',
        latestVersionTag: 'v1.1.0',
        isOutdated: true,
      },
      demo,
      'ja',
      (key) => key,
    );
    expect(ctx).toEqual({
      orgSlug: 'dbd-league',
      orgName: 'DBD League',
      rulesetSlug: 'season-1',
      rulesetName: 'シーズン1',
      versionTag: 'v1.0.0',
    });
  });

  it('encodes Uint8Array to base64 accurately', () => {
    const bytes = new TextEncoder().encode('rbd-test');
    expect(uint8ArrayToBase64(bytes)).toBe('cmJkLXRlc3Q=');
  });
});

describe('@rbd/web API adapters', () => {
  it('normalizes sandbox state payloads with array or map file listings', () => {
    const fromArray = normalizeSandboxState({
      ok: true,
      files: ['general.yaml', 'manifest.yaml'],
      diagnostics: [],
      ruleset: null,
      diff: null,
    });
    expect(fromArray.ok).toBe(true);
    expect(fromArray.files).toEqual(['general.yaml', 'manifest.yaml']);

    const fromMap = normalizeSandboxState({
      ok: false,
      files: { 'manifest.yaml': 'schema_version: 1', 'pool.yaml': '' },
      diagnostics: [{ severity: 'error', code: 'missing_file', file: 'general.yaml', message: 'missing' }],
    });
    expect(fromMap.ok).toBe(false);
    expect(fromMap.files).toEqual(['manifest.yaml', 'pool.yaml']);
    expect(fromMap.diagnostics).toHaveLength(1);
  });

  it('builds properly encoded export & dump URLs', () => {
    expect(publicExportUrl('my-org', 'season-1', 'v1.0.0', 'zip', 'ja')).toBe(
      '/api/public/rulesets/my-org/season-1/versions/v1.0.0/export?format=zip&locale=ja',
    );
    expect(orgDumpUrl('my-org', 'season-1', 'markdown', 'en', 'v1.0.0')).toBe(
      '/api/orgs/my-org/rulesets/season-1/dump?format=markdown&locale=en&version=v1.0.0',
    );
    expect(sandboxExportMarkdownUrl('pt-BR')).toBe('/api/sandbox/export/markdown?locale=pt-BR');
  });

  it('preserves structured metadata on ApiClientError', () => {
    const err = new ApiClientError(429, 'rate_limited', 'Slow down', { retryAfter: 300 });
    expect(err.status).toBe(429);
    expect(err.code).toBe('rate_limited');
    expect(err.details?.retryAfter).toBe(300);
  });
});

describe('@rbd/web static security headers', () => {
  it('defines CSP, nosniff, referrer-policy and robots headers in public/_headers', () => {
    const content = readFileSync(new URL('../public/_headers', import.meta.url), 'utf8');
    expect(content).toMatch(/^\/\*$/m);
    // The rules of `/*` come first, up to the first rule for a narrower path.
    const [site, preview] = content.split(/^\/preview\/\*$/m);
    const headers = Object.fromEntries(
      site!
        .split('\n')
        .filter((line) => line.startsWith('  ') && line.includes(':'))
        .map((line) => {
          const idx = line.indexOf(':');
          return [line.slice(0, idx).trim(), line.slice(idx + 1).trim()];
        }),
    );
    expect(headers['X-Content-Type-Options']).toBe('nosniff');
    expect(headers['Referrer-Policy']).toBe('strict-origin-when-cross-origin');
    expect(headers['X-Robots-Tag']).toBe('noindex, nofollow, noai, noimageai');
    // A preview link must not leak through `Referer`; the site's own value is removed first.
    expect(preview).toContain('  ! Referrer-Policy\n  Referrer-Policy: no-referrer\n');
    const csp = headers['Content-Security-Policy']!;
    for (const directive of [
      "default-src 'self'",
      "script-src 'self' https://challenges.cloudflare.com",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob: https://cdn.discordapp.com",
      'frame-src https://challenges.cloudflare.com',
      "connect-src 'self' https://challenges.cloudflare.com",
      "worker-src 'self'",
      "object-src 'none'",
      "frame-ancestors 'none'",
      "base-uri 'none'",
      "form-action 'self'",
    ]) {
      expect(csp).toContain(directive);
    }
  });

  it('lets other sites frame the gallery embed, and nothing else', () => {
    const content = readFileSync(new URL('../public/_headers', import.meta.url), 'utf8');
    const rules = Object.fromEntries(
      content
        .split(/^(?=\/)/m)
        .slice(1)
        .map((rule) => [rule.split('\n')[0], rule]),
    );
    const framed = Object.keys(rules).filter((path) => /frame-ancestors (?!'none')/.test(rules[path]!));
    expect(framed).toEqual(['/embed/gallery/*']);
    const embed = rules['/embed/gallery/*']!;
    // Two policies would both apply, and the site's own one forbids every frame.
    expect(embed).toMatch(/ {2}! Content-Security-Policy\n {2}Content-Security-Policy: /);
    expect(embed).toContain("script-src 'self';");
    // Still not indexed: the rule of `/*` stays.
    expect(embed).not.toContain('X-Robots-Tag');
    expect(rules['/gallery/*']).toContain('Referrer-Policy: no-referrer');
    // Cloudflare ignores longer lines.
    for (const line of content.split('\n')) expect(line.length).toBeLessThan(2000);
  });
});
