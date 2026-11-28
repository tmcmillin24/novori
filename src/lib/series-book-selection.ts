import { getNovoriSearchBookIsbn, peekNovoriBookSearch, resolvePendingSearchBook, searchNovoriBookWorkMetadata, type GoogleBookSearchItem } from './book-search';
import { createBookReadCache } from './book-read-cache';
import type { SearchSeriesLink } from './discover-book-opening';
import { readSeriesEdition } from './series-edition-cache';
import { resolveSeriesOpening } from './series-book-opening';
import { supabase } from './supabase';
import { stripCatalogSeriesPosition } from '../../supabase/functions/_shared/book-edition-metadata';
import { preferredSeriesWork, seriesIdentityMatches } from '../../supabase/functions/_shared/series-lookup';

type SeriesOpening = {
  seriesId: number;
  bookId: number;
  seriesName: string;
  member: { title: string; authors: string[]; isbns: string[] };
  verifiedEdition?: GoogleBookSearchItem;
};

/** All openings and attachments share the series member's verified edition cache. */
export function readNovoriSeriesBook({ seriesId, bookId, seriesName, member, verifiedEdition }: SeriesOpening) {
  function canOpenFromSearch(book: GoogleBookSearchItem) {
    const work = book.novoriWork;
    if (work?.series) return work.resolvedSeriesEdition === true &&
      work.series.id === seriesId && work.series.bookId === bookId;
    if (book.novoriSearch) return false;
    const suppliedTitle = book.novoriEdition?.originalTitle ?? book.volumeInfo.title ?? '';
    return stripCatalogSeriesPosition(suppliedTitle) === suppliedTitle;
  }

  return readSeriesEdition<GoogleBookSearchItem>(seriesId, bookId, async () => {
    if (verifiedEdition && canOpenFromSearch(verifiedEdition)) return verifiedEdition;
    return resolveSeriesOpening(member, seriesName, title => peekNovoriBookSearch(title)?.filter(canOpenFromSearch), async () => {
      const { data, error } = await supabase.functions.invoke<{ book: GoogleBookSearchItem | null }>('hardcover-series', {
        body: { mode: 'resolve-edition', seriesId, bookId }, timeout: 18000,
      });
      if (error || !data || !('book' in data)) throw error ?? new Error('Edition lookup was incomplete');
      return data.book;
    }, async title => (await searchNovoriBookWorkMetadata(title)).filter(canOpenFromSearch));
  });
}

type SeriesLookup = {
  series: { id: number; name: string; slug?: string } | null;
  books: { id: number; title: string; authors: string[]; isbns?: string[]; position?: number | null }[];
};

const readSearchSeriesLink = createBookReadCache<SearchSeriesLink | null>();

export async function resolveSearchBookForOpening(candidate: GoogleBookSearchItem) {
  const book = await resolvePendingSearchBook(candidate);
  if (!book.novoriSearch?.verifySeries || book.novoriWork?.series) return book;

  // A labeled printing with no matched series is checked individually after
  // a tap. A slow ratings batch cannot send it to the alternate edition.
  const title = stripCatalogSeriesPosition(book.volumeInfo.title ?? '');
  const authors = book.volumeInfo.authors ?? [];
  const isbn = getNovoriSearchBookIsbn(book);
  const preferred = preferredSeriesWork({ title, authors });
  const series = await readSearchSeriesLink(JSON.stringify([book.id, title, authors, isbn]), async () => {
    const { data, error } = await supabase.functions.invoke<SeriesLookup>('hardcover-series', {
      body: { googleBookId:book.id, title, authors, isbn, isbns:book.novoriWork?.isbns.slice(0, 8) ?? [] },
      timeout: 8000,
    });
    if (error || !data || !Array.isArray(data.books)) throw error ?? new Error('Series lookup was incomplete.');
    if (data.series === null && !preferred) return null;
    const found = data.series;
    if (!found || !Number.isSafeInteger(found.id) || found.id < 1 || !found.name?.trim() ||
        (preferred && found.slug !== preferred.slug)) throw new Error('Could not verify this series.');
    const members = data.books.filter(member => Number.isSafeInteger(member.id) && member.id > 0 &&
      typeof member.title === 'string' && Array.isArray(member.authors) &&
      seriesIdentityMatches(member, { title, authors }, found.name) &&
      (!preferred || member.position === preferred.position));
    if (members.length !== 1) throw new Error('Could not verify this series edition.');
    const [member] = members;
    return { id:found.id, name:found.name, bookId:member.id, position:member.position ?? null,
      isbns:member.isbns?.slice(0, 20) ?? [] };
  });
  const work = book.novoriWork;
  return {
    ...book,
    novoriSearch: undefined,
    ...(series && work ? {
      volumeInfo: { ...book.volumeInfo, title },
      novoriWork: { ...work, series, hardcoverBookId:series.bookId, hardcoverRating:null, hardcoverRatingsCount:null, hardcoverReviewsCount:null },
    } : {}),
  };
}

/** Only an edition verified for this series can be written into a new attachment. */
export async function resolveSearchSeriesSelection(candidate: GoogleBookSearchItem, read = readNovoriSeriesBook) {
  const book = candidate.novoriSearch ? await resolveSearchBookForOpening(candidate) : candidate;
  const work = book.novoriWork;
  const series = work?.series;
  if (!work || !series) return book;
  const title = book.volumeInfo.title ?? '';
  const { value: edition } = await read({
    seriesId: series.id,
    bookId: series.bookId,
    seriesName: series.name,
    member: { title, authors: book.volumeInfo.authors ?? [], isbns: series.isbns },
    verifiedEdition: work.resolvedSeriesEdition ? book : undefined,
  });
  if (!edition) throw new Error('Could not verify this series edition.');
  if (work.resolvedSeriesEdition && edition.id === book.id) return book;

  return {
    ...edition,
    volumeInfo: { ...edition.volumeInfo, title: title || edition.volumeInfo.title },
    novoriWork: {
      ...work,
      googleBookIds: [...new Set([...work.googleBookIds, edition.id])],
      resolvedSeriesEdition: true,
      canonicalCoverUrl: edition.id === book.id ? work.canonicalCoverUrl : edition.novoriWork?.canonicalCoverUrl,
    },
  };
}
