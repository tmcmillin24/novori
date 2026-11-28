import { peekNovoriBookSearch, searchNovoriBookWorkMetadata, type GoogleBookSearchItem } from './book-search';
import { readSeriesEdition } from './series-edition-cache';
import { resolveSeriesOpening } from './series-book-opening';
import { supabase } from './supabase';
import { stripCatalogSeriesPosition } from '../../supabase/functions/_shared/book-edition-metadata';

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

/** Only an edition verified for this series can be written into a new attachment. */
export async function resolveSearchSeriesSelection(book: GoogleBookSearchItem, read = readNovoriSeriesBook) {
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
