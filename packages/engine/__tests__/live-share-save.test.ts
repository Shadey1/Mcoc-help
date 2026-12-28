import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { onRequestGet, onRequestPut } from '../../../functions/api/share/[id]';

/**
 * Live-share saves run against Cloudflare KV's free plan (1,000 writes a day
 * for the whole account), so these tests count writes as well as results.
 * They live here because everything under functions/ is deployed as a route.
 */
const ID = 'abcd1234';
const TOKEN = 'abcdefgh12345678';
const champ = (sig: number) => ({ championId: 'hulk', rank: 5, sig, ascension: 'A0' });

let store: Map<string, string>;
let put: ReturnType<typeof vi.fn>;

const context = (body?: unknown): never =>
  ({
    params: { id: ID },
    env: { ROSTERS: { get: async (k: string) => store.get(k) ?? null, put } },
    request: new Request(`https://example.test/api/share/${ID}`, {
      method: body ? 'PUT' : 'GET',
      body: body ? JSON.stringify(body) : undefined,
    }),
  }) as never;

const CREATED = '2026-12-28T11:00:00.000Z';
const save = (changes: Record<string, unknown>, token = TOKEN) =>
  onRequestPut(context({ token, lastSyncedAt: CREATED, ...changes }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime('2026-12-28T12:00:00Z');
  store = new Map([
    [
      `share:${ID}`,
      JSON.stringify({
        label: null,
        champions: [champ(20)],
        mode: 'live',
        createdAt: '2026-12-28T11:00:00.000Z',
        lastSyncedAt: '2026-12-28T11:00:00.000Z',
        expiresAt: '2027-06-26T11:00:00.000Z',
        deleteToken: TOKEN,
      }),
    ],
  ]);
  put = vi.fn(async (k: string, v: string) => void store.set(k, v));
});
afterEach(() => vi.useRealTimers());

describe('live-share saves', () => {
  it('writes once for a changed roster', async () => {
    const res = await save({ champions: [champ(40)] });
    expect(res.status).toBe(200);
    expect(put).toHaveBeenCalledTimes(1);
    const shared = (await (await onRequestGet(context())).json()) as Record<string, unknown>;
    expect(shared.champions).toEqual([champ(40)]);
    expect(shared).not.toHaveProperty('saves');
    expect(shared).not.toHaveProperty('deleteToken');
  });

  it('writes nothing for an unchanged roster', async () => {
    const res = await save({ champions: [champ(20)] });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id: ID, lastSyncedAt: '2026-12-28T11:00:00.000Z' });
    expect(put).not.toHaveBeenCalled();
  });

  it('still saves label and mode changes', async () => {
    await save({ label: 'Main' });
    await save({ mode: 'snapshot' });
    expect(put).toHaveBeenCalledTimes(2);
  });

  it('refreshes an unchanged share once a day', async () => {
    vi.setSystemTime('2026-12-29T11:00:00Z');
    await save({ champions: [champ(20)] });
    await save({ champions: [champ(20)] });
    expect(put).toHaveBeenCalledTimes(1);
  });

  it('saves an undone change when KV still serves the old copy', async () => {
    const oldCopy = store.get(`share:${ID}`)!;
    const first = (await (await save({ champions: [champ(40)] })).json()) as {
      lastSyncedAt: string;
    };
    store.set(`share:${ID}`, oldCopy);
    vi.setSystemTime('2026-12-28T12:00:15Z');
    await save({ champions: [champ(20)], lastSyncedAt: first.lastSyncedAt });
    expect(put).toHaveBeenCalledTimes(2);
  });

  it('writes when the client does not say what it last synced', async () => {
    await save({ champions: [champ(20)], lastSyncedAt: undefined });
    expect(put).toHaveBeenCalledTimes(1);
  });

  it('writes nothing for a wrong token', async () => {
    const res = await save({ champions: [champ(40)] }, 'wrongwrongwrong1');
    expect(res.status).toBe(403);
    expect(put).not.toHaveBeenCalled();
  });

  it('stops at 120 saves an hour, then allows more the next hour', async () => {
    for (let i = 0; i < 120; i++) await save({ champions: [champ(i % 2 ? 20 : 40)] });
    expect(put).toHaveBeenCalledTimes(120);
    expect((await save({ champions: [champ(60)] })).status).toBe(429);
    expect(put).toHaveBeenCalledTimes(120);
    vi.setSystemTime('2026-12-28T13:00:00Z');
    expect((await save({ champions: [champ(60)] })).status).toBe(200);
  });
});
