import { providerTrace } from '../_shared/provider-observability.ts';
import { cleanCatalogBookTitle, stripCatalogSeriesPosition, catalogWorkTitleKey, normalizeCatalogAuthor } from '../_shared/book-edition-metadata.ts';
import { cacheDigest, cachedHardcoverFetch, cachedProviderValue, createCacheAdmin, readProviderCache, requireReader, writeProviderCache, recordHit } from '../_shared/provider-cache.ts';
import { claimApiCacheRefresh } from '../_shared/api-cache-guard.ts';
import { readSearchSeriesMembers, readSearchWorkEditions } from '../_shared/author-search-catalog.ts';
import { preferredSeriesWork, verifiedSeriesMembership } from '../_shared/series-lookup.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type',
};

type InputBook = {
  googleBookId: string;
  title?: string;
  authors?: string[];
  isbns: string[];
  seriesLabelAlias?: true;
  resolveWork?: true;
};

type HardcoverAuthor = {
  name?: string | null;
  canonical?: {
    name?: string | null;
  } | null;
};

type HardcoverContribution = {
  author?: HardcoverAuthor | null;
};

type SeriesSummary = { id: number; name: string; slug?: string };
type ReaderSeries = { id: number; name: string; position: number | null };
type HardcoverBookCore = {
  id: number;
  title: string;
  rating: number | string | null;
  ratings_count: number;
  reviews_count: number;
  users_count: number;
  canonical_id?: number | null;
  compilation?: boolean;
  contributions?: HardcoverContribution[];
  book_series?: { position?: number | null; series?: SeriesSummary }[];
};

type EditionIsbns = { isbn_10: string | null; isbn_13: string | null };
type HardcoverBook = HardcoverBookCore & {
  canonical?: (HardcoverBookCore & { editions?: EditionIsbns[] }) | null;
  editions?: EditionIsbns[];
};

type WorkMatch = HardcoverBookCore & { editionIsbns?: string[] };

function normalizeText(
  value?: string | null
) {
  return (
    value ??
    ''
  )
    .toLowerCase()
    .normalize('NFKD')
    .replace(
      /[\u0300-\u036f]/g,
      ''
    )
    .replace(
      /[^a-z0-9]+/g,
      ' '
    )
    .trim();
}

function normalizeIsbn(
  value?: string | null
) {
  return (
    value
      ?.replace(
        /[^0-9Xx]/g,
        ''
      )
      .toUpperCase() ??
    ''
  );
}

function canonicalizeTitle(
  value?: string | null
) {
  let title =
    normalizeText(
      cleanCatalogBookTitle(value ?? '')
    );

  const suffixes = [
    ' limited edition',
    ' deluxe edition',
    ' special edition',
    ' collectors edition',
    ' collector s edition',
    ' exclusive edition',
    ' anniversary edition',
    ' hardcover edition',
    ' paperback edition',
    ' international edition',
    ' movie tie in edition',
    ' tv tie in edition',
    ' mass market paperback',
    ' large print edition',
    ' uncut edition',
    ' illustrated edition',
    ' gift edition',
    ' ebook edition',
    ' kindle edition',
    ' a novel',
  ];

  let changed =
    true;

  while (
    changed
  ) {
    changed =
      false;

    for (
      const suffix of
        suffixes
    ) {
      if (
        title.endsWith(
          suffix
        )
      ) {
        title =
          title
            .slice(
              0,
              -suffix.length
            )
            .trim();

        changed =
          true;
      }
    }
  }

  return catalogWorkTitleKey(title, value ?? undefined);
}

function getAuthorNames(
  book:
    | HardcoverBook
    | HardcoverBookCore
) {
  return (
    book.contributions ??
    []
  )
    .flatMap(
      (
        contribution
      ) => [
        contribution.author
          ?.canonical
          ?.name,
        contribution.author
          ?.name,
      ]
    )
    .filter(
      (
        value
      ): value is string =>
        Boolean(
          value
        )
    )
    .map(name => normalizeText(normalizeCatalogAuthor(name)))
    .filter(Boolean);
}

function authorsMatch(
  expectedAuthors: string[],
  book:
    | HardcoverBook
    | HardcoverBookCore
) {
  if (
    expectedAuthors.length ===
    0
  ) {
    return true;
  }

  const expected =
    expectedAuthors
      .map(name => normalizeText(normalizeCatalogAuthor(name)))
      .filter(Boolean);

  const actual =
    getAuthorNames(
      book
    );

  if (
    actual.length ===
    0
  ) {
    return false;
  }

  return expected.some(
    (
      expectedAuthor
    ) =>
      actual.some(
        (
          actualAuthor
        ) =>
          actualAuthor ===
            expectedAuthor ||
          actualAuthor.includes(
            expectedAuthor
          ) ||
          expectedAuthor.includes(
            actualAuthor
          )
      )
  );
}

function titlesMatch(
  expectedTitle: string,
  candidateTitle: string,
  seriesLabelAlias = false,
) {
  const expected =
    canonicalizeTitle(
      expectedTitle
    );

  const candidate = canonicalizeTitle(seriesLabelAlias ? stripCatalogSeriesPosition(candidateTitle) : candidateTitle);

  return Boolean(expected && candidate && expected === candidate);
}

function resolveCanonicalBook(
  book: HardcoverBook
): HardcoverBookCore {
  if (
    book.canonical &&
    book.canonical.id
  ) {
    return book.canonical;
  }

  return book;
}

function workSeries(book: HardcoverBookCore, input: InputBook): ReaderSeries | undefined {
  if (!input.resolveWork || !input.title || !input.authors?.length) return undefined;
  const wanted = { title: input.title, authors: input.authors };
  const preferred = preferredSeriesWork(wanted);
  const candidate = {
    id: book.id,
    title: stripCatalogSeriesPosition(book.title),
    compilation: book.compilation,
    contributions: getAuthorNames(book).map(name => ({ author: { name } })),
  };
  const links = new Map<number, ReaderSeries>();
  for (const link of book.book_series ?? []) {
    const series = link.series;
    if (!series || !Number.isSafeInteger(series.id) || series.id < 1 || !series.name?.trim() ||
        (preferred && series.slug !== preferred.slug)) continue;
    if (!verifiedSeriesMembership({ ...candidate, book_series: [link] }, wanted)) continue;
    const position = typeof link.position === 'number' && Number.isFinite(link.position) ? link.position : null;
    links.set(series.id, { id: series.id, name: series.name, position: preferred?.position ?? position });
  }
  const candidates = [...links.values()];
  const positioned = candidates.filter(link => link.position !== null);
  return candidates.length === 1 ? candidates[0] : positioned.length === 1 ? positioned[0] : undefined;
}

function chooseBestBook(books: HardcoverBook[], input: InputBook, knownId?: number, titleOnly = false) {
  const { title, authors = [], resolveWork, seriesLabelAlias } = input;
  const allowSeriesLabel = resolveWork || seriesLabelAlias;
  const byCanonicalId = new Map<number, WorkMatch>();
  const authorKeys = new Set(authors.map(name => normalizeText(normalizeCatalogAuthor(name))));
  const matchesAuthor = (book: HardcoverBookCore) => resolveWork
    ? getAuthorNames(book).some(name => authorKeys.has(name))
    : authorsMatch(authors, book);

  for (
    const book of
      books
  ) {
    if (
      (title && !titlesMatch(
        title,
        book.title,
        allowSeriesLabel,
      )) ||
      !matchesAuthor(book)
    ) {
      continue;
    }

    const resolved = knownId === book.id ? book : resolveCanonicalBook(book);

    if (resolveWork && (book.compilation || resolved.compilation || !matchesAuthor(resolved))) continue;
    if (knownId && resolved.id !== knownId) continue;
    if (title && resolved.id !== book.id && !titlesMatch(title, resolved.title, allowSeriesLabel)) continue;

    const existing = byCanonicalId.get(resolved.id);
    const editionIsbns = resolveWork ? [...new Set([
      ...(existing?.editionIsbns ?? []),
      ...(book.editions ?? []).flatMap(edition => [edition.isbn_13, edition.isbn_10].map(normalizeIsbn)),
      ...(book.canonical?.editions ?? []).flatMap(edition => [edition.isbn_13, edition.isbn_10].map(normalizeIsbn)),
      ...((book as WorkMatch).editionIsbns ?? []),
    ].filter(Boolean))] : undefined;

    if (
      !existing ||
      (
        resolved.users_count ??
        0
      ) >
        (
          existing.users_count ??
          0
        )
    ) {
      byCanonicalId.set(resolved.id, { ...resolved, editionIsbns });
    } else if (editionIsbns) {
      existing.editionIsbns = editionIsbns;
    }
  }

  let candidates = [...byCanonicalId.values()];
  if (resolveWork && !knownId && titleOnly && candidates.length > 1) {
    // Series membership can distinguish a work from an alternate record with
    // the same title and author. Otherwise require a unique bare-title match.
    const seriesCandidates = candidates.filter(book => workSeries(book, input));
    candidates = seriesCandidates.length === 1 ? seriesCandidates : candidates.filter(book => titlesMatch(title ?? '', book.title));
    if (candidates.length !== 1) return undefined;
  }
  return candidates.sort((a,b) =>
    (b.users_count ?? 0) - (a.users_count ?? 0)
    || (b.reviews_count ?? 0) - (a.reviews_count ?? 0)
    || (b.ratings_count ?? 0) - (a.ratings_count ?? 0)
    || a.id - b.id
  )[0];
}

async function hardcoverRequest(admin: ReturnType<typeof createCacheAdmin>, token: string, query: string, variables: Record<string, unknown>, onCacheRead?: (row: any) => void) {
  const response = await cachedHardcoverFetch(admin, 'https://api.hardcover.app/v1/graphql', {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  }, 86400000, 3 * 86400000, 'hardcover_popularity', onCacheRead);
  return response.json();
}

function parseSearchBooks(results: any): HardcoverBook[] {
  return (Array.isArray(results?.hits) ? results.hits : []).map((hit: any) => {
    const result = hit?.document;
    if (!result?.id || !result.title) return null;
    return {
      id: Number(result.id), title: String(result.title), rating: result.rating == null ? null : Number(result.rating),
      ratings_count: Number(result.ratings_count ?? 0), reviews_count: Number(result.reviews_count ?? 0),
      users_count: Number(result.users_count ?? 0), canonical_id: result.canonical_id == null ? null : Number(result.canonical_id),
      contributions: (Array.isArray(result.author_names) ? result.author_names : []).map((name: string) => ({ author: { name, canonical: null } })),
    };
  }).filter(Boolean);
}

type Popularity = {
  usersCount: number;
  rating: number | null;
  ratingsCount: number | null;
  reviewsCount: number | null;
  hardcoverBookId: number;
  work?: {
    title: string;
    isbns: string[];
    seriesId?: number;
    series?: ReaderSeries;
    resolvedSeriesEdition?: boolean;
  };
};
function cachedPopularity(row: any): Popularity | null {
  const value = row?.response_json;
  return value?.kind === 'book_popularity' ? value.value : value;
}

type CacheRow = NonNullable<Awaited<ReturnType<typeof readProviderCache>>>;

function usablePopularityRow(row: CacheRow | undefined) {
  return row && (Date.parse(row.expires_at) > Date.now() ||
    (cachedPopularity(row) && Date.parse(row.stale_until) > Date.now())) ? row : undefined;
}

async function readPopularityRows(admin: ReturnType<typeof createCacheAdmin>, provider: string, keys: string[]) {
  const unique = [...new Set(keys)];
  const batches = [];
  for (let offset = 0; offset < unique.length; offset += 30) {
    batches.push(admin.from('book_api_cache')
      .select('request_key,response_json,status_code,fetched_at,expires_at,stale_until')
      .eq('provider', provider).in('request_key', unique.slice(offset, offset + 30)));
  }
  const responses = await Promise.all(batches);
  const rows = new Map<string, CacheRow>();
  for (const { data, error } of responses) {
    if (error) throw new Error('Could not read shared popularity cache: ' + error.message);
    for (const row of data ?? []) rows.set(row.request_key, row);
  }
  return rows;
}

async function mapPopularityBatch<T, R>(items: T[], run: (item: T) => Promise<R>) {
  const results: R[] = [];
  for (let offset = 0; offset < items.length; offset += 8) {
    results.push(...await Promise.all(items.slice(offset, offset + 8).map(run)));
  }
  return results;
}

function toPopularity(best: HardcoverBookCore): Popularity {
  const count = (value?: number | null) => value != null && Number.isSafeInteger(Number(value)) && Number(value) >= 0
    ? Number(value) : null;
  const rating = best.rating == null ? NaN : Number(best.rating);
  return { usersCount: count(best.users_count) ?? 0, rating: rating >= 0 && rating <= 5 ? rating : null,
    ratingsCount: count(best.ratings_count), reviewsCount: count(best.reviews_count), hardcoverBookId: best.id };
}

const workFields = 'compilation book_series { position series { id name slug } }';

const bookFields = (resolveWorks: boolean) => `
  id
  title
  rating
  ratings_count
  reviews_count
  users_count
  canonical_id${resolveWorks ? '\n  ' + workFields : ''}
  contributions {
    author {
      name
      canonical {
        name
      }
    }
  }
  canonical {
    id
    title
    rating
    ratings_count
    reviews_count
    users_count
    canonical_id${resolveWorks ? '\n    ' + workFields + '\n    editions(limit: 16, order_by: { id: asc }) { isbn_10 isbn_13 }' : ''}
    contributions {
      author {
        name
        canonical {
          name
        }
      }
    }
  }
`;

Deno.serve(async request => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  const respond = (payload: unknown, status = 200) => new Response(JSON.stringify(payload), {
    status, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
  let requestTrace:ReturnType<typeof providerTrace>|undefined;
  try {
    const admin = createCacheAdmin();requestTrace=providerTrace(admin);
    await requireReader(admin, request);
    const token = Deno.env.get('HARDCOVER_API_TOKEN') ?? Deno.env.get('HARDCOVER_API_KEY') ?? Deno.env.get('HARDCOVER_TOKEN');
    if (!token) throw new Error('Hardcover API token is not configured.');
    const body = await request.json();
    const allowTitleFallback = body?.allowTitleFallback === true;
    const resolveWorks = body?.resolveWorks === true;
    const books: InputBook[] = (Array.isArray(body?.books) ? body.books : []).slice(0, 40).map((book: any) => ({
      googleBookId: String(book?.googleBookId ?? ''), title: String(book?.title ?? '').trim(),
      authors: (Array.isArray(book?.authors) ? book.authors : []).filter((author: any) => typeof author === 'string' && author.trim()).map((author: string) => author.trim()),
      isbns: Array.from(new Set<string>((Array.isArray(book?.isbns) ? book.isbns : []).map(normalizeIsbn).filter(Boolean))),
      ...(book?.seriesLabelAlias === true ? { seriesLabelAlias: true as const } : {}),
      ...(resolveWorks && book?.resolveWork === true && typeof book?.title === 'string' && book.title.trim() && Array.isArray(book.authors) && book.authors.length
        ? { resolveWork: true as const } : {}),
    })).filter((book: InputBook) => book.googleBookId && (book.isbns.length || (allowTitleFallback && book.title)));
    if (!books.length) return respond({ popularity: {} });
    const provider = 'hardcover_popularity';
    let sourceExpiresAt = Infinity;
    const noteSource = (row: any) => { sourceExpiresAt = Math.min(sourceExpiresAt, Date.parse(row.expires_at)); };
    const freshMs = 86400000, staleMs = 3 * freshMs;
    const workInputs = books.filter(book => book.resolveWork);
    const seriesMatches = workInputs.length ? await readSearchSeriesMembers(admin, workInputs.map(book => ({
      title: book.title ?? '', authors: book.authors ?? [], isbns: book.isbns.slice(0, 8),
    }))).catch(() => []) : [];
    const seriesByEditionId = new Map(workInputs.map((book, index) => [book.googleBookId, seriesMatches[index]]));
    const prepared = await Promise.all(books.map(async book => {
      const identity = { title: canonicalizeTitle(book.title), authors: (book.authors ?? []).map(normalizeText).sort() };
      const series = seriesByEditionId.get(book.googleBookId);
      const verifiedSeries = series ? { seriesId: series.series.id, bookId: series.member.id } : undefined;
      const bookPrefix = book.resolveWork ? 'search-work-edition:v2:' : book.seriesLabelAlias ? 'author-series-book:v1:' : 'book:v5:';
      const workPrefix = book.seriesLabelAlias ? 'author-series-work:v1:' : 'work:v5:';
      return {
        book, series, verifiedSeries,
        key: bookPrefix + await cacheDigest({ ...identity, isbns: book.isbns.slice().sort(), allowTitleFallback, verifiedSeries }),
        workKey: !book.resolveWork && identity.title && identity.authors.length ? workPrefix + await cacheDigest(identity) : null,
      };
    }));
    // If a verified series relationship appears after the first author search,
    // only that match needs to be resolved again.
    const batchEntries = prepared.map(({ book, verifiedSeries }) => ({
      ...book, ...(verifiedSeries ? { verifiedSeries } : {}),
    })).sort((a, b) => a.googleBookId.localeCompare(b.googleBookId));
    const batchKey = (resolveWorks ? 'search-works:v2:' : 'popularity:v6:') +
      await cacheDigest({ allowTitleFallback, books: batchEntries });
    type SeriesEvidence = NonNullable<typeof prepared[number]['series']>;
    const popularityForSeries = ({ series, member }: SeriesEvidence): Popularity => ({
      hardcoverBookId: member.id, usersCount: 0, rating: null, ratingsCount: null, reviewsCount: null,
      work: {
        title: member.title, isbns: member.isbns ?? [], seriesId: series.id,
        series: { id: series.id, name: series.name, position: member.position },
      },
    });
    let incomplete = false;
    const available: Record<string, Popularity> = {};
    const payload = await cachedProviderValue({ admin, provider, key: batchKey, freshMs, staleMs, valueLifetime: value => Object.keys(value.popularity).length < books.length ? { freshMs: 6 * 3600000, staleMs: 6 * 3600000 } : { freshMs, staleMs }, leaseSeconds: 90, sourceExpiresAt: () => sourceExpiresAt, load: async () => {
      const cachedRows = await readPopularityRows(admin, provider, prepared.flatMap(item => item.workKey ? [item.workKey, item.key] : [item.key]));
      const misses: typeof prepared = [];
      const hits: string[] = [];
      for (const item of prepared) {
        let work = item.workKey ? cachedRows.get(item.workKey) : undefined;
        if (work && !cachedPopularity(work) && !allowTitleFallback) work = undefined;
        let cached = work && Date.parse(work.expires_at) > Date.now() ? work : cachedRows.get(item.key);
        if (cached && !cachedPopularity(cached)) {
          const fetchedAt = Date.parse(cached.fetched_at ?? '');
          if (!Number.isFinite(fetchedAt) || Date.now() - fetchedAt >= 6 * 3600000) cached = undefined;
        }
        if (cached && Date.parse(cached.expires_at) > Date.now()) {
          noteSource(cached);
          hits.push(cached === work ? item.workKey! : item.key);
          const result = cachedPopularity(cached);
          if (result) available[item.book.googleBookId] = result;
          continue;
        }
        misses.push(item);
      }
      const recordHits = mapPopularityBatch(hits, key => recordHit(admin, provider, key, false)).catch(() => {});
      const claimed = await mapPopularityBatch(misses, async item => {
        const claim = await claimApiCacheRefresh(admin, provider, allowTitleFallback && item.workKey ? item.workKey : item.key, crypto.randomUUID(), 60);
        return { item, acquired: claim.acquired };
      });
      const pending = claimed.filter(claim => claim.acquired).map(claim => claim.item);
      const waiting = claimed.filter(claim => !claim.acquired).map(claim => claim.item);
      const knownIds = [...new Set(pending.flatMap(item => item.series ? [item.series.member.id] : []))].sort((a, b) => a - b);
      const allIsbns = [...new Set<string>(pending.flatMap(item => item.book.isbns))].sort();
      const fields = bookFields(resolveWorks);
      const editionFields = 'editions { isbn_10 isbn_13 }';
      let isbnBooks: HardcoverBook[] = [];
      if (allIsbns.length || knownIds.length) {
        const isbnFilter = '{ editions: { _or: [{ isbn_10: { _in: $isbns } }, { isbn_13: { _in: $isbns } }] } }';
        const filter = knownIds.length ? `{ _or: [${isbnFilter}, { id: { _in: $ids } }] }` : isbnFilter;
        const response = await hardcoverRequest(admin, token, `query HardcoverByIsbn($isbns: [String!]!${knownIds.length ? ', $ids: [Int!]!' : ''}) {
          books(where: ${filter}) {
            ${fields} ${editionFields}
          }
        }`, { isbns: allIsbns, ...(knownIds.length ? { ids: knownIds } : {}) }, noteSource);
        if (!Array.isArray(response?.data?.books)) throw new Error('Hardcover edition lookup was incomplete.');
        isbnBooks = response.data.books;
      }
      const matches = new Map<string, WorkMatch>();
      for (const item of pending) {
        const wanted = new Set(item.book.isbns);
        const knownId = item.series?.member.id;
        const linked = isbnBooks.filter(book => book.id === knownId || book.canonical?.id === knownId ||
          book.editions?.some(edition => wanted.has(normalizeIsbn(edition.isbn_10)) || wanted.has(normalizeIsbn(edition.isbn_13))));
        const best = chooseBestBook(linked, item.book, knownId);
        if (best) matches.set(item.key, best);
      }
      const titleMisses = pending.filter(item => {
        if (!allowTitleFallback || !item.book.title) return false;
        const matched = matches.get(item.key);
        if (!matched) return true;
        const linkedSeries = workSeries(matched, item.book);
        // A confirmed series member has the right work ID even if it has
        // no ratings yet. A title search cannot improve that identity.
        if (item.series || linkedSeries) return false;
        const unverifiedLabel = item.book.resolveWork &&
          (!titlesMatch(item.book.title, matched.title) || item.book.seriesLabelAlias);
        return matched.rating == null || Number(matched.ratings_count) === 0 || unverifiedLabel;
      });
      let titleFailure: { error: unknown } | undefined;
      if (titleMisses.length) try {
        // Up to forty title searches travel in one GraphQL request, rather than forty API pulls.
        const variables: Record<string, string> = {};
        const definitions: string[] = [], fields: string[] = [];
        titleMisses.forEach((item, index) => {
          const variable = 'query' + index;
          variables[variable] = [item.book.title, item.book.authors?.[0]].filter(Boolean).join(' ');
          definitions.push('$' + variable + ': String!');
          fields.push(`book${index}: search(query: $${variable}, query_type: "Book", per_page: 50, page: 1,
            fields: "title,author_names,isbns,alternative_titles", weights: "5,4,5,1", typos: "2,2,0,2",
            sort: "_text_match:desc,users_count:desc") { results }`);
        });
        const response = await hardcoverRequest(admin, token, `query HardcoverSearchBatch(${definitions.join(',')}) { ${fields.join('\n')} }`, variables, noteSource);
        // Search documents establish candidate IDs, not authoritative rating
        // totals. Hydrate the first five matching works per input in one cached
        // books query (at most 200 IDs), then rank their actual library counts.
        if (!response?.data || response?.errors?.length) throw new Error('Hardcover title lookup was incomplete.');
        const candidates = new Map<string, HardcoverBook[]>();
        titleMisses.forEach((item, index) => {
          candidates.set(item.key, parseSearchBooks(response.data['book' + index]?.results)
            .filter(book => chooseBestBook([book], item.book))
            .slice(0,5));
        });
        const ids = [...new Set([...candidates.values()].flat().map(book => book.id))].sort((a,b)=>a-b);
        if (ids.length) {
          const details = await hardcoverRequest(admin, token, `query HardcoverSearchStats($ids: [Int!]!) {
            books(where: { id: { _in: $ids } }, limit: 200) { ${fields}${resolveWorks
              ? ' editions(limit: 16, order_by: { id: asc }) { isbn_10 isbn_13 }' : ''} }
          }`, {ids}, noteSource);
          if (!Array.isArray(details?.data?.books)) throw new Error('Hardcover ratings lookup was incomplete.');
          const hydrated: HardcoverBook[] = details.data.books;
          titleMisses.forEach(item => {
            const wanted = new Set(candidates.get(item.key)?.map(book => book.id));
            const prior = matches.get(item.key);
            const knownId = item.series?.member.id;
            const exactId = item.book.resolveWork && prior && titlesMatch(item.book.title ?? '', prior.title) &&
              (!item.book.seriesLabelAlias || workSeries(prior, item.book)) ? prior.id : undefined;
            const best = chooseBestBook([...(prior ? [prior] : []), ...hydrated.filter(book => wanted.has(book.id))],
              item.book, knownId ?? exactId, !exactId);
            if (best) matches.set(item.key, best);
          });
        }
      } catch (error) {
        titleFailure = { error };
      }
      const unresolved = new Set(titleFailure ? titleMisses.map(item => item.key) : []);
      await mapPopularityBatch(pending, async item => {
        const best = matches.get(item.key);
        const series = item.series;
        const fallback = series ? popularityForSeries(series) : null;
        if (unresolved.has(item.key)) {
          if (fallback) available[item.book.googleBookId] = fallback;
          return;
        }
        const result = best ? toPopularity(best) : fallback;
        if (best && result && item.book.resolveWork) {
          const link = fallback?.work?.series ?? workSeries(best, item.book);
          const verifiedIsbns = (best.editionIsbns ?? []).filter(isbn => !item.book.isbns.includes(isbn));
          result.work = {
            title: series?.member.title ?? stripCatalogSeriesPosition(best.title),
            isbns: [...new Set([...(series?.member.isbns ?? []), ...verifiedIsbns, ...(best?.editionIsbns ?? [])])]
              .filter(isbn => /^(?:\d{13}|\d{9}[\dX])$/.test(isbn)).slice(0, 20),
            ...(link ? { seriesId: link.id, series: link } : {}),
          };
        }
        // Null is a confirmed no-match and is cached too. Errors never become no-matches.
        await writeProviderCache(admin, provider, item.key, { kind: 'book_popularity', value: result },
          best ? freshMs : 6 * 3600000, best ? staleMs : 6 * 3600000, sourceExpiresAt);
        if (result) {
          available[item.book.googleBookId] = result;
          if (item.workKey) await writeProviderCache(admin, provider, item.workKey, result, freshMs, staleMs, sourceExpiresAt);
        } else if (allowTitleFallback && item.workKey) {
          await writeProviderCache(admin, provider, item.workKey, {kind: 'book_popularity', value: null}, 6 * 3600000, 6 * 3600000, sourceExpiresAt);
        }
      });
      await recordHits;
      if (titleFailure) throw titleFailure.error;
      const waitingKeys = waiting.map(item => allowTitleFallback && item.workKey ? item.workKey : item.key);
      let peerRows = await readPopularityRows(admin, provider, waitingKeys);
      // Poll a single shared batch when the peer is our only source. A
      // catalog search with useful hits can serve them immediately.
      if (!resolveWorks || (!Object.keys(available).length && !waiting.some(item => item.series))) {
        for (let attempt = 0; attempt < 11 && waitingKeys.some(key => !usablePopularityRow(peerRows.get(key))); attempt++) {
          await new Promise(resolve => setTimeout(resolve, 250));
          peerRows = await readPopularityRows(admin, provider, waitingKeys);
        }
      }
      let stillRefreshing = false;
      for (const item of waiting) {
        const cached = usablePopularityRow(peerRows.get(allowTitleFallback && item.workKey ? item.workKey : item.key));
        if (!cached) {
          stillRefreshing = true;
          continue;
        }
        noteSource(cached);
        const result = cachedPopularity(cached);
        if (result) available[item.book.googleBookId] = result;
      }
      if (stillRefreshing) {
        const busy = new Error('Provider refresh is already in progress.');
        busy.name = 'CacheRefreshBusy';
        throw busy;
      }
      return { popularity: available };
    } }).catch(error => {
      for (const { book, series } of prepared) {
        if (series && !available[book.googleBookId]) available[book.googleBookId] = popularityForSeries(series);
      }
      if (!Object.keys(available).length) throw error;
      incomplete = true;
      return { popularity: available };
    });
    // The cached work result is small. Edition choices are read from the current
    // catalog, so a later verified series opening can improve either author view.
    const editionItems = resolveWorks ? books.flatMap((book: InputBook) => {
      const match = payload.popularity[book.googleBookId];
      if (!match?.work || !book.resolveWork) return [];
      const hasSeriesEdition = Boolean(match.work.seriesId);
      if (!hasSeriesEdition && !book.seriesLabelAlias) return [];
      return [{ id: book.googleBookId, title: match.work.title, authors: book.authors ?? [],
        isbns: match.work.isbns, hardcoverBookId: match.hardcoverBookId, seriesId: match.work.seriesId }];
    }) : [];
    const editions = editionItems.length ? await readSearchWorkEditions(admin, editionItems).catch(() => []) : [];
    const popularity = { ...payload.popularity };
    const catalogEditions = Object.fromEntries(editionItems.flatMap((entry, index) => {
      const edition = editions[index];
      if (!edition) return [];
      const match = popularity[entry.id];
      popularity[entry.id] = { ...match, work: {
        ...match.work!, isbns: [...new Set([...edition.isbns, ...entry.isbns])].slice(0, 20),
        resolvedSeriesEdition: edition.resolvedSeriesEdition,
      } };
      return [[entry.id, edition.book]];
    }));
    return respond({ ...payload, popularity, ...(editionItems.length ? { catalogEditions } : {}),
      ...(incomplete ? { incomplete } : {}), cacheTrace: providerTrace(admin) });
  } catch (error) {
    console.error('hardcover-search-popularity failed:', error);
    return respond({ cacheTrace:requestTrace, error: error instanceof Error ? error.message : 'Could not load Hardcover popularity.' }, 503);
  }
});
