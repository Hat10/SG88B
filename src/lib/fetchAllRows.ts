// Supabase (PostgREST) returnerer maks 1000 rader per spørring som standard
// (prosjektets «Max rows»-innstilling) — uten feilmelding, bare stille kuttet.
// grocery_items passerte 1000 rader 2026-12-12 (avhukede rader blir liggende
// til noen trykker «Tøm handlet»), og siden load() sorterer eldste først
// forsvant da akkurat de NYESTE varene fra handlelisten selv om de var lagret.
//
// fetchAllRows henter side for side til en side kommer tilbake ufullstendig.
// PAGE_SIZE må ikke være større enn serverens grense, ellers ser en kuttet
// side ut som den siste. Sidene må hentes med en stabil sortering (f.eks.
// created_at + id) så ingen rad hopper mellom sidene.

export const PAGE_SIZE = 1000;

type PageResult<T> = { data: T[] | null; error: { message: string } | null };

/**
 * `fetchPage(from, to)` skal hente radene from..to (inklusive, som
 * supabase-js sin .range()). Returnerer alle radene, eller { data: null,
 * error } hvis en side feiler — aldri en halv liste, så kalleren kan beholde
 * forrige tilstand i stedet for å vise en avkortet handleliste.
 */
export async function fetchAllRows<T>(
  fetchPage: (from: number, to: number) => PromiseLike<PageResult<T>>,
  pageSize = PAGE_SIZE,
): Promise<PageResult<T>> {
  const all: T[] = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await fetchPage(from, from + pageSize - 1);
    if (error || !data) return { data: null, error: error ?? { message: 'Ingen data' } };
    all.push(...data);
    if (data.length < pageSize) return { data: all, error: null };
  }
}
