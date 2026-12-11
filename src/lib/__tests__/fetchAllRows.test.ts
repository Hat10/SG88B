import { describe, it, expect } from 'vitest';
import { fetchAllRows } from '../fetchAllRows';

const source = (n: number, failAt?: number) => {
  const rows = Array.from({ length: n }, (_, i) => i);
  const calls: [number, number][] = [];
  const fetchPage = async (from: number, to: number) => {
    calls.push([from, to]);
    if (failAt !== undefined && from >= failAt) return { data: null, error: { message: 'boom' } };
    return { data: rows.slice(from, to + 1), error: null };
  };
  return { fetchPage, calls };
};

describe('fetchAllRows', () => {
  it('henter alle rader over flere sider (1011 rader, sider på 1000)', async () => {
    const { fetchPage, calls } = source(1011);
    const { data } = await fetchAllRows(fetchPage, 1000);
    expect(data).toHaveLength(1011);
    expect(data?.[1010]).toBe(1010);
    expect(calls).toEqual([[0, 999], [1000, 1999]]);
  });

  it('nøyaktig full side: én ekstra, tom side avslutter', async () => {
    const { fetchPage, calls } = source(4);
    expect((await fetchAllRows(fetchPage, 2)).data).toEqual([0, 1, 2, 3]);
    expect(calls).toHaveLength(3);
  });

  it('tom tabell', async () => {
    expect((await fetchAllRows(source(0).fetchPage, 1000)).data).toEqual([]);
  });

  it('feil på en senere side gir ingen halv liste', async () => {
    const res = await fetchAllRows(source(5, 2).fetchPage, 2);
    expect(res.data).toBeNull();
    expect(res.error?.message).toBe('boom');
  });
});
