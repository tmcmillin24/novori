import { providerTrace, noteProviderCache, noteProviderUpstream, finishProviderAttempt } from './provider-observability.ts';
import { validPageCount, readEditionPages } from './edition-pages.ts';
import { normalizeBookGenres } from './book-genres.ts';
import { preferredCoverIsbn } from './catalog-cover-preferences.ts';
import { normalizeIsbnDbEdition, isCatalogCollection, isCatalogSupplement, catalogWorkTitleKey, audioEditionPenalty } from './book-edition-metadata.ts';
import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { cachedProviderValue, createCacheAdmin, fetchJsonWithTimeout, requireReader } from './provider-cache.ts';
import { recordGoogleBooksInCatalog } from './book-catalog.ts';
import { readVerifiedCatalogSearch, scopedSeriesSearchTitles, searchMatchedEdition, seriesSearchQuery, shouldTryTitleSearch } from './series-search-recovery.ts';

export const isbnDbEnabled = () => Deno.env.get('NOVORI_BOOK_PROVIDER') === 'isbndb';
const PROVIDER = 'isbndb';
const DAY = 86_400_000;
type Book = { id: string; source: { provider: string; isbn13: string }; volumeInfo: any; novoriEdition?: { binding?: string; format?: string; originalTitle?: string } };
type SearchPage = { items: Book[]; totalItems: number };

export function validIsbn13(value: unknown): string | null {
  const text = typeof value === 'string' ? value.replace(/[\s-]/g, '') : '';
  if (!/^(978|979)\d{10}$/.test(text)) return null;
  const sum = [...text].reduce((total, digit, i) => total + Number(digit) * (i % 2 ? 3 : 1), 0);
  return sum % 10 === 0 ? text : null;
}

export function isbn13From10(value: string): string | null {
  const text = value.replace(/[\s-]/g, '').toUpperCase();
  if (!/^\d{9}[\dX]$/.test(text)) return null;
  if ([...text].reduce((n, d, i) => n + (d === 'X' ? 10 : Number(d)) * (10 - i), 0) % 11) return null;
  const first = '978' + text.slice(0, 9);
  const sum = [...first].reduce((n, d, i) => n + Number(d) * (i % 2 ? 3 : 1), 0);
  return first + ((10 - sum % 10) % 10);
}

function normalize(text: string) {
  return text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

export function identityMatches(book: Book, title: string, author = '') {
  const requested = {volumeInfo:{title}};
  if (isCatalogCollection(book) !== isCatalogCollection(requested) ||
      isCatalogSupplement(book) !== isCatalogSupplement(requested)) return false;
  const actual = catalogWorkTitleKey(book.volumeInfo.title ?? '', book.novoriEdition?.originalTitle);
  const wanted = catalogWorkTitleKey(title);
  const by = normalize((book.volumeInfo.authors ?? []).join(' ')).split(/\s+/);
  // Match complete title words, and author prefixes (Freida vs Freida McFadden).
  return !audioEditionPenalty(book) && wanted.length > 0 && wanted === actual
    && normalize(author).split(/\s+/).filter(Boolean).every(word => by.some(part => part.startsWith(word)));
}

export function stableIsbnDbCover(value: unknown): string | undefined {
 try {
  if(typeof value!=='string')return;
  const url=new URL(value.trim());
  if(!['http:','https:'].includes(url.protocol) || url.hostname!=='images.isbndb.com' || url.username || url.password ||
   /placeholder|no[-_]?image|no[-_]?cover|default/i.test(url.pathname) ||
   [...url.searchParams.keys()].some(key=>/signature|expires|token|credential|^imgtk$/i.test(key)))return;
  url.protocol='https:';return url.toString();
 } catch {return;}
}
export function retainedIsbnDbImageLinks(old: any, current: any) {
 const variants=['extraLarge','large','medium','small','thumbnail','smallThumbnail'];
 const usable=variants.some(key=>{try {const url=new URL(old?.[key]);return ['http:','https:'].includes(url.protocol) && !url.username && !url.password && !/placeholder|no[-_]?image|no[-_]?cover|default/i.test(url.pathname) && ![...url.searchParams.keys()].some(name=>/signature|expires|token|credential|^imgtk$/i.test(name));}catch{return false;}});
 return usable?old:current;
}
export function adaptIsbnDbBook(raw: any, id?: string): Book | null {
  const isbn = validIsbn13(raw?.isbn13) ?? validIsbn13(raw?.isbn) ?? isbn13From10(String(raw?.isbn10 ?? raw?.isbn ?? ''));
  if (!isbn || typeof raw?.title !== 'string' || !raw.title.trim()) return null;
  const image=stableIsbnDbCover(raw.image);
  return normalizeIsbnDbEdition({
    id: id ?? `nv_${isbn}`,
    source: { provider: PROVIDER, isbn13: isbn },
    novoriEdition: { binding: typeof raw.binding === 'string' ? raw.binding : undefined },
    volumeInfo: {
      title: raw.title.trim(), authors: Array.isArray(raw.authors) ? raw.authors.filter((v: unknown) => typeof v === 'string') : [],
      publisher: typeof raw.publisher === 'string' ? raw.publisher : undefined,
      publishedDate: typeof raw.date_published === 'string' ? raw.date_published : undefined,
      description: typeof raw.synopsis === 'string' ? raw.synopsis : undefined,
      pageCount: validPageCount(raw.pages),
      language: ({ eng: 'en', fra: 'fr', spa: 'es', deu: 'de' } as Record<string, string>)[raw.language] ?? raw.language,
      categories: normalizeBookGenres(raw.subjects),
      industryIdentifiers: [{ type: 'ISBN_13', identifier: isbn }, ...(typeof raw.isbn10 === 'string' && isbn13From10(raw.isbn10) === isbn ? [{ type: 'ISBN_10', identifier: raw.isbn10 }] : [])],
      // These are compatibility rendition slots, not a claim of original resolution.
      imageLinks: image ? { thumbnail: image, small: image, medium: image } : undefined,
    },
  });
}

async function upstream(admin: SupabaseClient, userId: string, path: string) {
  const key = Deno.env.get('ISBNDB_API_KEY');
  if (!key) throw new Error('ISBNdb credentials are not configured.');
  const deadline = Date.now() + 8000;
  const requestId = crypto.randomUUID();
  const route = path.startsWith('/books/') ? 'search' : 'detail';
  while (true) {
    const { data, error } = await admin.rpc('novori_begin_isbndb_request', { p_user_id: userId || null, p_request_id: requestId, p_route: route });
    if (error) throw new Error('ISBNdb quota controls are unavailable. Apply the ISBNdb migration first.');
    const claim = Array.isArray(data) ? data[0] : data;
    if (claim?.allowed) break;
    if (claim?.reason !== 'rate_limit' || Date.now() >= deadline) {
      const blocked = new Error('Book lookup is busy or has reached its usage allowance. Please try again shortly.');
      blocked.name = 'CacheQuotaBlocked';
      throw blocked;
    }
    await new Promise(resolve => setTimeout(resolve, Math.min(1200, Math.max(100, Number(claim.retry_ms) || 250))));
  }
  noteProviderUpstream(admin, PROVIDER, route);
  const response = await fetchJsonWithTimeout('https://api2.isbndb.com' + path, { headers: { Authorization: key } });
  await finishProviderAttempt(admin, requestId, response, PROVIDER);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`ISBNdb lookup unavailable (${response.status}).`);
  return response.json();
}

async function attachIdentities(admin: SupabaseClient, books: Book[]): Promise<Book[]> {
  if (!books.length) return [];
  const isbns = [...new Set(books.map(book => book.source.isbn13))];
  const { data: aliases, error } = await admin.from('novori_book_provider_ids').select('isbn13,book_id').in('isbn13', isbns);
  if (error) throw new Error('Could not read book identity mappings.');
  const ids = new Map<string, string>((aliases ?? []).map((row: any) => [row.isbn13, row.book_id]));
  const missing = books.filter(book => !ids.has(book.source.isbn13));
  if (missing.length) {
    const { data: old, error: oldError } = await admin.from('book_editions').select('isbn_13,provider_book_id,metadata')
      .eq('provider', 'google_books').in('isbn_13', missing.map(book => book.source.isbn13));
    if (oldError) throw new Error('Could not verify existing book identities.');
    const entries = missing.map(book => {
      const matching = (old ?? []).filter((row: any) => row.isbn_13 === book.source.isbn13 && row.metadata
        && identityMatches(row.metadata as Book, book.volumeInfo.title, (book.volumeInfo.authors ?? []).join(' ')));
      const id = matching.sort((a: any, b: any) => a.provider_book_id.localeCompare(b.provider_book_id))[0]?.provider_book_id ?? book.id;
      return { isbn13: book.source.isbn13, book_id: id };
    });
    const unique = [...new Map(entries.map(row => [row.isbn13, row])).values()];
    const { error: writeError } = await admin.from('novori_book_provider_ids').upsert(unique, { onConflict: 'isbn13', ignoreDuplicates: true });
    if (writeError) throw new Error('Could not save book identity mappings.');
    // A simultaneous first lookup may have established an alias already.
    const { data: saved, error: readError } = await admin.from('novori_book_provider_ids').select('isbn13,book_id').in('isbn13', isbns);
    if (readError) throw new Error('Could not confirm book identity mappings.');
    for (const row of saved ?? []) ids.set(row.isbn13, row.book_id);
  }
  if (isbns.some(isbn => !ids.has(isbn))) throw new Error('Book identity mapping is incomplete.');
  return books.map(book => ({ ...book, id: ids.get(book.source.isbn13)! }));
}

// Save the verified Hardcover edition as detail-only metadata. The regular
// ISBNdb result can supersede it later. This does not write cover or work rows.
export async function saveHardcoverSeriesEdition(admin: SupabaseClient, edition: Book): Promise<Book> {
  const [book] = await attachIdentities(admin, [edition]);
  const {error} = await admin.from('google_books_catalog').upsert({
    google_book_id:`hardcover-series:${book.id}`, metadata:book, detail_complete:true, fetched_at:new Date().toISOString(),
  }, {onConflict:'google_book_id'});
  if (error) throw new Error('Could not save the verified Hardcover edition.');
  return book;
}

async function readHardcoverSeriesEdition(admin: SupabaseClient, id: string): Promise<Book | null> {
  const {data,error} = await admin.from('google_books_catalog').select('metadata').eq('google_book_id',`hardcover-series:${id}`).maybeSingle();
  if (error) return null;
  const book = data?.metadata;
  return book?.source?.provider === 'hardcover' && validIsbn13(book.source.isbn13) &&
    book.volumeInfo?.language === 'en' && book.volumeInfo?.title && book.id === id ? book : null;
}

async function ingest(admin: SupabaseClient, raw: any): Promise<Book | null> {
  const mapped = adaptIsbnDbBook(raw);
  if (!mapped) return null;
  return (await attachIdentities(admin, [mapped]))[0];
}

async function catalog(admin: SupabaseClient, books: Book[], complete = true) {
  if (!books.length) return;
  // This legacy column stores Novori's compatibility ID; source records remain explicitly ISBNdb.
  const { error } = await admin.from('google_books_catalog').upsert(books.map(book => ({
    google_book_id: book.id, metadata: book, detail_complete: complete, fetched_at: new Date().toISOString(),
  })), { onConflict: 'google_book_id', ignoreDuplicates: !complete });
  if (error) throw new Error('Could not save ISBNdb book details.');
  await recordGoogleBooksInCatalog(admin, { items: books }, complete, 'isbndb_lookup', PROVIDER);
}

export async function lookupIsbnDbEdition(admin: SupabaseClient, userId: string, isbn: string): Promise<Book | null> {
  const book = await cachedProviderValue<Book | null>({ admin, provider: PROVIDER, key: `book:v2:${isbn}`, leaseSeconds: 60, freshMs: 30 * DAY, staleMs: 60 * DAY,
    valueLifetime: value => value === null ? { freshMs: 6 * 3600000, staleMs: 6 * 3600000 } : { freshMs: 30 * DAY, staleMs: 60 * DAY },
    load: async () => {
      const raw = await upstream(admin, userId, '/book/' + isbn);
      let book = raw?.book ? await ingest(admin, raw.book) : null;
      if (book) {
        const { data: prior, error } = await admin.from('google_books_catalog')
          .select('metadata,detail_complete').eq('google_book_id', book.id).maybeSingle();
        if (error) throw new Error('Could not read existing edition metadata.');
        // Automatic metadata revalidation retains established edition artwork.
        // Canonical Hardcover/manual selections remain owned by the cover reader.
        const old = prior?.detail_complete ? prior.metadata?.volumeInfo : null;
        if (old && identityMatches(book, old.title ?? '', old.authors?.[0] ?? ''))
          book = { ...book, volumeInfo: { ...book.volumeInfo, imageLinks: retainedIsbnDbImageLinks(old.imageLinks,book.volumeInfo.imageLinks), pageCount: validPageCount(book.volumeInfo.pageCount) ?? validPageCount(old.pageCount) } };
      }
      if (book && book.source.isbn13 !== isbn) throw new Error('ISBNdb returned a different edition.');
      await catalog(admin, book ? [book] : []);
      return book;
    },
  });
  return book ? normalizeIsbnDbEdition(book) : null;
}

const searchText = (query: string) => query.replace(/\b(?:intitle|inauthor):/gi, '').replace(/"/g, '').normalize('NFKC').replace(/\s+/g, ' ').trim();
const searchCacheKey = (text: string, page: number, titleOnly: boolean) => `${titleOnly ? 'title-search:v1' : 'search:v2'}:${text.toLowerCase()}:${page}`;

export async function isbnDbSearch(admin: SupabaseClient, userId: string, query: string, startIndex = 0, { resolvePreferredCover = true, titleOnly = false } = {}) {
  if (typeof query !== 'string' || query.length < 2 || query.length > 200 || !Number.isInteger(startIndex) || startIndex < 0 || startIndex > 1000) throw new Error('Invalid book search.');
  const isbnText = query.replace(/^isbn:/i, '').trim();
  const isbn = validIsbn13(isbnText) ?? isbn13From10(isbnText);
  if (isbn) { const book = await lookupIsbnDbEdition(admin, userId, isbn); return { items: book ? [book] : [], totalItems: book ? 1 : 0 }; }
  const text = searchText(query);
  if (!text || text.length > 150) throw new Error('Book search must be no longer than 150 characters.');
  const page = Math.floor(startIndex / 40) + 1;
  const response = await cachedProviderValue<SearchPage>({ admin, provider: PROVIDER, key: searchCacheKey(text, page, titleOnly), leaseSeconds: 60, freshMs: 7 * DAY, staleMs: 14 * DAY,
    load: async () => {
      const raw = await upstream(admin, userId, `/books/${encodeURIComponent(text)}?page=${page}&pageSize=40${titleOnly ? "&column=title&shouldMatchAll=true" : ""}`);
      if (raw === null) return {items: [] as Book[], totalItems: 0};
      if (!Array.isArray(raw.books)) throw new Error('ISBNdb returned an invalid search response.');
      const mapped = raw.books.map((item: any) => adaptIsbnDbBook(item)).filter((book: Book | null): book is Book => Boolean(book));
      const linked = await attachIdentities(admin, mapped);
      const books = [...new Map(linked.map(book => [book.id, book])).values()];
      await catalog(admin, books, false);
      return { items: books, totalItems: Number(raw.total) || books.length };
    },
  });
  // Resolve an explicit owner's edition preference through the normal cache and
  // quota path. Preserve search IDs and metadata; only ingest its publisher art.
  for (const item of resolvePreferredCover ? response.items : []) {
    const preferred = preferredCoverIsbn(item.volumeInfo);
    if (preferred && preferred !== item.source.isbn13) {
      try { await lookupIsbnDbEdition(admin, userId, preferred); } catch { /* Keep usable cached search results. */ }
      break;
    }
  }
  return { ...response, items: response.items.map(normalizeIsbnDbEdition) };
}

async function recoverTitleSearch(admin: SupabaseClient, userId: string, search: NonNullable<ReturnType<typeof seriesSearchQuery>>, ranked: Book[]) {
  const matches = (books: Book[]) => books.map(book => searchMatchedEdition(normalizeIsbnDbEdition(book), search))
    .filter((book): book is Book => book !== null);
  if (search.prefixes.length) {
    // The series resolver may already have searched the exact title under a
    // different spelling of the combined query. Read all likely keys at once.
    const keys = [search.title, ...search.prefixes.map(prefix => prefix.title)].map(title => searchCacheKey(searchText(title), 1, true));
    try {
      const { data, error } = await admin.from('book_api_cache').select('request_key,response_json')
        .eq('provider', PROVIDER).in('request_key', [...new Set(keys)]).gt('expires_at', new Date().toISOString());
      if (error) return [];
      for (const row of data ?? []) {
        const items = row.response_json?.items;
        const cached = Array.isArray(items) ? matches(items) : [];
        if (cached.length) {
          noteProviderCache(admin, PROVIDER, 'hit-title-search', row.request_key);
          return cached;
        }
      }
    } catch { return []; /* A cache outage must not turn into more provider calls. */ }
  }

  for (const title of scopedSeriesSearchTitles(ranked, search)) {
    const scoped = await isbnDbSearch(admin, userId, title, 0, { resolvePreferredCover: false, titleOnly: true }).catch(() => null);
    if (!scoped) return [];
    const recovered = matches(scoped.items);
    if (recovered.length) return recovered;
  }
  return [];
}

async function searchCatalog(admin: SupabaseClient, userId: string, query: string, startIndex: number) {
  const isbnText = typeof query === 'string' ? query.replace(/^isbn:/i, '').trim() : '';
  const search = startIndex === 0 && typeof query === 'string' && query.length <= 200 &&
    !validIsbn13(isbnText) && !isbn13From10(isbnText) ? seriesSearchQuery(query) : null;
  if (!search) return isbnDbSearch(admin, userId, query, startIndex);

  const verifiedCatalog = readVerifiedCatalogSearch<Book>(admin, search);
  const ranked = await isbnDbSearch(admin, userId, query, startIndex).catch(async error => {
    if ((await verifiedCatalog).length === 0) throw error;
    return { items: [] as Book[], totalItems: 0 };
  });
  let recovered = await verifiedCatalog;
  if (!recovered.length && shouldTryTitleSearch(ranked.items, search)) {
    recovered = await recoverTitleSearch(admin, userId, search, ranked.items);
  }
  const items = [...new Map([...ranked.items, ...recovered.map(normalizeIsbnDbEdition)].map(book => [book.id, book])).values()];
  // Extra exact hits do not shift the provider's page boundaries.
  return { items, totalItems: ranked.totalItems || items.length };
}

async function detail(admin: SupabaseClient, userId: string, id: string) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(id)) throw new Error('Invalid book identifier.');
  const { data: rows, error } = await admin.from('book_editions')
    .select('isbn_13,isbn_10,metadata,detail_complete').eq('provider_book_id', id).limit(20);
  if (error) throw new Error('Could not read existing book mapping.');
  const cached = (rows ?? []).find((row: any) => row.metadata?.source?.provider === 'isbndb' && row.metadata?.volumeInfo?.title) ??
    (rows ?? []).find((row: any) => row.metadata?.volumeInfo?.title);
  // Cached catalog books remain openable even when ISBNdb lacks a legacy ISBN.
  if (cached?.detail_complete) {
    const { data: source, error: sourceError } = await admin.from('google_books_catalog')
      .select('fetched_at').eq('google_book_id', id).maybeSingle();
    // A cache outage retains usable details; it must not trigger provider traffic.
    if (sourceError) { noteProviderCache(admin,PROVIDER,'hit-catalog',id); return { ...normalizeIsbnDbEdition(cached.metadata), id }; }
    const fetchedAt = Date.parse(source?.fetched_at ?? '');
    if (Number.isFinite(fetchedAt) && fetchedAt <= Date.now() && Date.now() - fetchedAt < 30 * DAY) {
      noteProviderCache(admin,PROVIDER,'hit-catalog',id); return { ...normalizeIsbnDbEdition(cached.metadata), id };
    }
  }
  const isbn = validIsbn13(id.replace(/^nv_/, '')) ??
    (rows ?? []).map((row: any) => validIsbn13(row.isbn_13) ?? isbn13From10(row.isbn_10 ?? '')).find(Boolean);
  if (!isbn) return cached ? { ...normalizeIsbnDbEdition(cached.metadata), id } : await readHardcoverSeriesEdition(admin,id);
  try {
    const book = await lookupIsbnDbEdition(admin, userId, isbn);
    return book ? { ...book, id } : cached ? { ...normalizeIsbnDbEdition(cached.metadata), id } : await readHardcoverSeriesEdition(admin,id);
  } catch (error) {
    if (cached) return { ...normalizeIsbnDbEdition(cached.metadata), id };
    const fallback = await readHardcoverSeriesEdition(admin,id);
    if (fallback) return fallback;
    throw error;
  }
}

export async function handleIsbnDbRequest(request: Request, kind: 'search' | 'detail' | 'resolve') {
  const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type', 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers });
  if (request.method === 'OPTIONS') return new Response('ok', { headers });
  if (request.method !== 'POST') return json({ ok: false, status: 405, error: 'Method not allowed.' }, 405);
  let requestTrace:ReturnType<typeof providerTrace>|undefined;
  try {
    const admin = createCacheAdmin();requestTrace=providerTrace(admin);
    let user;
    try { user = await requireReader(admin, request); } catch { return json({ ok: false, status: 401, error: 'A valid reader session is required.' }, 401); }
    const body = await request.json();
    let data: unknown;
    if (kind === 'search') data = await searchCatalog(admin, user.id, body.query, body.startIndex ?? 0);
    else if (kind === 'detail') {
      data = await detail(admin, user.id, body.volumeId);
      if (!data) return json({ ok: false, status: 404, error: 'This book edition is unavailable.' });
      const pages = await readEditionPages(admin,[{provider_book_id:body.volumeId,metadata:data}]);
      if (pages[body.volumeId]) (data as Book).volumeInfo.pageCount = pages[body.volumeId].pageCount;
    } else {
      if (!['isbn', 'identity', 'trending'].includes(body.mode)) throw new Error('Invalid resolver mode.');
      if (body.mode === 'isbn') {
        const isbn = validIsbn13(body.isbn) ?? isbn13From10(String(body.isbn ?? ''));
        if (!isbn) throw new Error('Invalid ISBN.');
        data = { kind: 'isbn', book: await lookupIsbnDbEdition(admin, user.id, isbn) };
      } else {
        if (typeof body.title !== 'string' || !body.title.trim() || body.title.length > 150 || (body.author != null && (typeof body.author !== 'string' || body.author.length > 150))) throw new Error('Invalid book identity.');
        const isbn = validIsbn13(body.isbn) ?? isbn13From10(String(body.isbn ?? ''));
        let book = isbn ? await lookupIsbnDbEdition(admin, user.id, isbn) : null;
        if (book && !identityMatches(book, body.title, body.author)) book = null;
        if (!book) {
          const found = await isbnDbSearch(admin, user.id, [body.title, body.author].filter(Boolean).join(' '));
          book = found.items.find(item => identityMatches(item, body.title, body.author)) ?? null;
        }
        data = { kind: body.mode, googleBookId: book?.id ?? null };
      }
    }
    const trace=providerTrace(admin);
    return json({ ok: true, status: 200, data, provider: PROVIDER, cacheTrace: trace, cache: { status: trace.upstream.isbndb ? 'miss' : 'hit', googleRequestMade: false, providerRequestMade: Boolean(trace.upstream.isbndb) } });
  } catch (error) {
    console.warn('ISBNdb book lookup failed:', error instanceof Error ? error.message : 'unknown');
    return json({ ok: false, cacheTrace: requestTrace, status: error instanceof Error && error.name === 'CacheQuotaBlocked' ? 429 : 503, error: 'Book lookup is temporarily unavailable. Please try again shortly.' });
  }
}
