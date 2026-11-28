import { audioEditionPenalty, isCatalogCollection, isCatalogSupplement, isCatalogAdaptation, stripCatalogSeriesPosition } from './book-edition-metadata.ts';
import { isEnglishBookLanguage } from './book-language.ts';
import { memberMatches, seriesMemberKeys } from './series-membership-cache.ts';
import { preferredSeriesWork } from './series-lookup.ts';
import { seriesIsbnKey, unknownSeriesLanguage, type ReadingEdition } from './series-reading-edition.ts';
import { isCorrectedSeriesId } from './verified-series-corrections.ts';

type SearchWork = { title: string; authors: string[]; isbns: string[] };
type SeriesMember = SearchWork & { id: number; position: number };
type Series = { id: number; name: string; slug?: string };
type Membership = { series: Series; member: SeriesMember; sourceKey: string };
type SeriesSource = { series: Series; books: SeriesMember[] };
type CachedEdition = ReadingEdition & {
  volumeInfo: {
    publishedDate?: string;
    imageLinks?: Record<string, string>;
    industryIdentifiers?: { type: string; identifier: string }[];
  };
};
type EditionRow = { provider_book_id: string; isbn_13: string | null; isbn_10: string | null; metadata: CachedEdition };
type CacheAdmin = ReturnType<typeof import('./provider-cache.ts').createCacheAdmin>;

const validId = (id: number) => Number.isSafeInteger(id) && id > 0 && !isCorrectedSeriesId(id);

function isbnKeys(values: (string | null | undefined)[]) {
  return new Set(values.map(value => seriesIsbnKey(value ?? undefined)).filter((value): value is string => Boolean(value)));
}

async function readSeriesRows(admin: CacheAdmin, keys: string[], until: 'expires_at' | 'stale_until' = 'expires_at') {
  const rows = new Map<string, unknown>();
  for (let offset = 0; offset < keys.length; offset += 80) {
    const { data, error } = await admin.from('book_api_cache').select('request_key,response_json')
      .eq('provider', 'hardcover_series').in('request_key', keys.slice(offset, offset + 80))
      .gt(until, new Date().toISOString());
    if (error) throw error;
    for (const row of data ?? []) rows.set(row.request_key, row.response_json);
  }
  return rows;
}

/** Reuse series identities in one batch. Older index rows point to the cached list. */
export async function readSearchSeriesMembers(admin: CacheAdmin, works: SearchWork[]) {
  const keys = works.map(work => seriesMemberKeys(work));
  const preferredWorks = works.map(preferredSeriesWork);
  const preferredKeys = preferredWorks.map(work => work
    ? [...new Set([work.position, 1])].map(position => `series:v7:${work.slug}:${position}`)
    : []);
  const rows = await readSeriesRows(admin, [...new Set([...keys.flat(), ...preferredKeys.flat()])]);
  const memberships = works.map((work, index) => {
    const preferred = preferredWorks[index];
    return keys[index].map((key: string) => rows.get(key) as Membership | undefined).filter(
      (fact: Membership | undefined): fact is Membership => Boolean(fact?.member &&
        validId(fact.series?.id) && (!preferred || fact.series.slug === preferred.slug) &&
        memberMatches(fact.member, work, fact.series.name)),
    );
  });
  const sourceKeys = [...new Set<string>(memberships.flat().flatMap((fact: Membership) =>
    !validId(fact.member.id) && fact.sourceKey?.startsWith('series:') ? [fact.sourceKey] : []))];
  const sources = await readSeriesRows(admin, sourceKeys);

  return memberships.map((facts: Membership[], index) => {
    const matches = facts.flatMap(fact => {
      if (validId(fact.member.id)) return [fact];
      const source = sources.get(fact.sourceKey) as SeriesSource | undefined;
      if (source?.series?.id !== fact.series.id || !Array.isArray(source.books)) return [];
      const member = source.books.find(book => validId(book.id) && book.position === fact.member.position &&
        memberMatches(book, works[index], fact.series.name));
      return member ? [{ ...fact, member }] : [];
    });
    // A verified parent series list can be available before the index is written.
    const preferred = preferredWorks[index];
    for (const key of preferredKeys[index]) {
      const cached = rows.get(key) as SeriesSource | undefined;
      if (!preferred || cached?.series?.slug !== preferred.slug || !validId(cached.series.id) || !Array.isArray(cached.books)) continue;
      const member = cached.books.find(book => validId(book.id) && book.position === preferred.position &&
        memberMatches(book, works[index], cached.series.name));
      if (member) return { series: cached.series, member, sourceKey: key };
    }
    const isbns = isbnKeys(works[index].isbns);
    const exact = matches.filter(({ member }) => [...isbnKeys(member.isbns ?? [])].some(isbn => isbns.has(isbn)));
    const candidates = exact.length ? exact : matches;
    return new Set(candidates.map(({ member }) => member.id)).size === 1 ? candidates[0] : undefined;
  });
}

type RankedWork = SearchWork & { hardcoverBookId: number; seriesId?: number };

function editionIsbns(edition: CachedEdition) {
  return isbnKeys([edition.source?.isbn13, ...(edition.volumeInfo.industryIdentifiers ?? []).map(row => row.identifier)]);
}

function matchesCachedEdition(edition: CachedEdition | undefined, work: RankedWork, linkedIsbns?: Set<string>) {
  const language = edition?.volumeInfo?.language;
  const acceptedLanguage = isEnglishBookLanguage(language) || (work.seriesId && !linkedIsbns && unknownSeriesLanguage(language));
  if (!edition?.volumeInfo?.title || !/^[\w-]{1,200}$/.test(edition.id ?? '') ||
      !acceptedLanguage || audioEditionPenalty(edition) ||
      isCatalogCollection(edition) || isCatalogSupplement(edition) || isCatalogAdaptation(edition)) return false;
  const title = stripCatalogSeriesPosition(edition.volumeInfo.title);
  const authors = edition.volumeInfo.authors ?? [];
  const isbns = editionIsbns(edition);
  return isbns.size > 0 && memberMatches({ title, authors }, work) &&
    (!linkedIsbns || [...isbns].some(isbn => linkedIsbns.has(isbn)));
}

/** Read real, linked editions only. A cached search must never invent a library ISBN. */
export async function readSearchWorkEditions(admin: CacheAdmin, works: RankedWork[]) {
  const seriesKeys = works.map(work => work.seriesId ? `resolved-edition:v1:${work.seriesId}:${work.hardcoverBookId}` : '');
  const wantedSeriesKeys = [...new Set(seriesKeys.filter(Boolean))];
  const resolved = await readSeriesRows(admin, wantedSeriesKeys);
  const stale = await readSeriesRows(admin, wantedSeriesKeys.filter(key => !resolved.get(key)), 'stale_until');
  const matchSets = works.map(work => isbnKeys(work.isbns));
  const preferred = works.map((work, index) => {
    const edition = (resolved.get(seriesKeys[index]) ?? stale.get(seriesKeys[index])) as CachedEdition | undefined;
    // This key already identifies a verified series opening. Its edition may
    // have been resolved by title when Hardcover's original ISBNs were sparse.
    return matchesCachedEdition(edition, work) ? edition : undefined;
  });
  // A different catalog printing might be legitimate, but only the series
  // resolver selects the reading edition for a known series work.
  const isbns = [...new Set(works.flatMap(work => work.seriesId ? [] : work.isbns))];
  const rows: EditionRow[] = [];
  for (const column of ['isbn_13', 'isbn_10'] as const) {
    const values = isbns.filter(isbn => isbn.length === (column === 'isbn_13' ? 13 : 10));
    for (let offset = 0; offset < values.length; offset += 80) {
      const { data, error } = await admin.from('book_editions').select('provider_book_id,isbn_13,isbn_10,metadata')
        .in('provider', ['isbndb', 'google_books']).in(column, values.slice(offset, offset + 80))
        .order('detail_complete', { ascending: false }).order('provider_book_id');
      if (error) throw error;
      rows.push(...(data ?? []));
    }
  }

  return works.map((work, index) => {
    let edition = preferred[index];
    if (!edition && !work.seriesId) {
      const isbns = matchSets[index];
      const row = rows.find(row => {
        const candidate = { ...row.metadata, id: row.provider_book_id };
        const rawTitle = candidate.novoriEdition?.originalTitle ?? candidate.volumeInfo?.title ?? '';
        return [...isbnKeys([row.isbn_13, row.isbn_10])].some(isbn => isbns.has(isbn)) &&
          stripCatalogSeriesPosition(rawTitle) === rawTitle && matchesCachedEdition(candidate, work, isbns);
      });
      if (row) edition = { ...row.metadata, id: row.provider_book_id };
    }
    if (!edition) return undefined;

    // Keep the response lean. The detail screen loads the full selected edition.
    const { title, subtitle, authors, language, publishedDate, imageLinks, industryIdentifiers } = edition.volumeInfo;
    return {
      isbns: [...editionIsbns(edition)],
      resolvedSeriesEdition: Boolean(preferred[index]),
      book: { id: edition.id, source: edition.source, novoriEdition: edition.novoriEdition,
        volumeInfo: { title, subtitle, authors, language, publishedDate, imageLinks, industryIdentifiers } },
    };
  });
}
