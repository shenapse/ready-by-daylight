import { CLOUDFLARE_TEST_SITE_KEY } from './api';

/** Why the check has to be started again: its script did not load, or the server refused the answer. */
export type HumanGateProblem = 'blocked' | 'rejected';

/**
 * What the human check shows. Only Cloudflare's test key gets the one-click button: with a real key
 * the server never accepts the dummy token, so a failure has to offer another attempt instead.
 */
export type HumanGateMode = 'loading' | 'widget' | 'test' | 'unavailable' | HumanGateProblem;

export function humanGateMode(
  human: { loading: boolean; siteKey: string },
  problem: HumanGateProblem | null,
): HumanGateMode {
  if (human.loading) return 'loading';
  if (!human.siteKey) return 'unavailable';
  if (human.siteKey === CLOUDFLARE_TEST_SITE_KEY) return 'test';
  return problem ?? 'widget';
}
