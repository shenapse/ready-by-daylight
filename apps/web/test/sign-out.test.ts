import { describe, expect, it, vi } from 'vitest';
import { formatMessage } from '../src/i18n/index.js';
import { createSignOutFlow, signOutQuestion } from '../src/lib/signOut.js';

function setup({ answer = true, sent = true } = {}) {
  const ask = vi.fn(async (_lost: readonly string[]) => answer);
  const send = vi.fn(async () => sent);
  return { ask, send, flow: createSignOutFlow(ask, send) };
}

describe('the logout', () => {
  it('asks nothing while no input is at risk', async () => {
    const { ask, send, flow } = setup();
    flow.guard(() => null);
    const onAsk = vi.fn();
    expect(await flow.signOut(onAsk)).toBe(true);
    expect(ask).not.toHaveBeenCalled();
    expect(onAsk).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledOnce();
  });

  it('names what may be lost, also where the page cannot, and sends nothing when the person stays', async () => {
    const { ask, send, flow } = setup({ answer: false });
    flow.guard(() => ['Notes', 'List']);
    const withdraw = flow.guard(() => ['Notes']);
    expect(await flow.signOut()).toBe(false);
    expect(ask).toHaveBeenLastCalledWith(['Notes', 'List']);
    withdraw();
    flow.guard(() => []);
    expect(await flow.signOut()).toBe(false);
    expect(ask).toHaveBeenCalledTimes(2);
    expect(send).not.toHaveBeenCalled();
  });

  it('asks again after a failure, and no longer once the page is gone', async () => {
    const { ask, send, flow } = setup({ sent: false });
    const withdraw = flow.guard(() => ['Notes']);
    expect(await flow.signOut()).toBe(false);
    expect(await flow.signOut()).toBe(false);
    expect(ask).toHaveBeenCalledTimes(2);
    withdraw();
    await flow.signOut();
    expect(ask).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenCalledTimes(3);
  });

  it('runs once for several clicks, during the question as well', async () => {
    let reply = (_confirmed: boolean) => {};
    const send = vi.fn(async () => true);
    const ask = vi.fn(() => new Promise<boolean>((resolve) => (reply = resolve)));
    const flow = createSignOutFlow(ask, send);
    flow.guard(() => ['Notes']);
    const first = flow.signOut();
    expect(await flow.signOut()).toBe(false);
    reply(true);
    expect(await first).toBe(true);
    expect(ask).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledOnce();
  });

  it('has its question in both languages', () => {
    for (const locale of ['en', 'ja'] as const) {
      const question = signOutQuestion((key) => formatMessage(locale, key), ['Notes']);
      expect(question).toMatchObject({ danger: true, effects: [{ text: 'Notes' }] });
      for (const text of [question.title, question.body, question.confirm]) expect(text).not.toMatch(/^account\./);
    }
  });
});
