import { createMemoryHistory, isRedirect } from '@tanstack/react-router';
import { describe, expect, it } from 'vitest';
import { router } from '../src/App';
import { loginReturnTo } from '../src/lib/returnTo';

async function visit(address: string) {
  router.update({ ...router.options, history: createMemoryHistory({ initialEntries: [address] }) });
  await router.load();
  const { pathname, search } = router.state.location;
  return { path: pathname, search };
}

describe('the address of the Web Editor', () => {
  it('is /editor, with the place in it', async () => {
    expect(await visit('/editor?tab=equipment&save=1&snapshot=source')).toMatchObject({ path: '/editor', search: { tab: 'equipment', save: 1 } });
  });

  it('was /try, which leads to the same place, also on the way back from a login', async () => {
    const search = (await visit('/try?tab=killers&killer=the_nurse&save=1')).search;
    expect(search).toMatchObject({ tab: 'killers', killer: 'the_nurse', save: 1 });
    // Without a document the router does not follow a redirect, so it is asked for directly.
    let thrown: unknown;
    try {
      router.routesByPath['/try'].options.beforeLoad!({ search } as never);
    } catch (error) {
      thrown = error;
    }
    expect(isRedirect(thrown) && thrown.options).toMatchObject({ to: '/editor', search, replace: true });
  });
});

describe('a login', () => {
  it('returns to every page there is', () => {
    const pages = Object.keys(router.routesByPath).map((path) => path.replace(/\$\w+/g, 'some-id1'));
    expect(pages).toEqual(expect.arrayContaining(['/', '/rules', '/terms', '/privacy', '/admin', '/workspace/some-id1/preview']));
    for (const pathname of pages) expect(loginReturnTo({ pathname, search: '?x=1' }), pathname).toBe(`${pathname}?x=1`);
  });
});
