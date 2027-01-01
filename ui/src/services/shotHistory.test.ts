import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchShotHistory } from './shotHistory';

function stubFetch(response: Partial<Response>) {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, ...response });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('fetchShotHistory', () => {
  it('asks for one profile and returns its shots', async () => {
    const shots = [{ timestamp: '2027-01-01T12:00:00' }];
    const fetchMock = stubFetch({ json: async () => ({ profile_id: 'a b', shots }) });
    await expect(fetchShotHistory('a b')).resolves.toEqual(shots);
    expect(fetchMock.mock.calls[0][0]).toBe('/api/shots/history?profile_id=a%20b');
  });

  it('rejects a failed request', async () => {
    stubFetch({ ok: false, status: 500 });
    await expect(fetchShotHistory('a')).rejects.toThrow('500');
  });

  it('rejects a response without shots', async () => {
    stubFetch({ json: async () => ({}) });
    await expect(fetchShotHistory('a')).rejects.toThrow('incomplete');
  });
});
