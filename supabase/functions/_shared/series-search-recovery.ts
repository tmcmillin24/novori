import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { audioEditionPenalty, isCatalogAdaptation, isCatalogCollection, isCatalogSupplement,
  normalizeCatalogAuthor, stripCatalogSeriesPosition } from './book-edition-metadata.ts';
import { isEnglishBookLanguage } from './book-language.ts';
import { seriesIsbnKey, unknownSeriesLanguage, type ReadingEdition } from './series-reading-edition.ts';

const searchKey = (value: string) => value.normalize('NFKD').toLowerCase()
  .replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

type Search = { title: string; queryKey: string; authorKey?: string; titleKeys: string[] };

export function seriesSearchQuery(query: string): Search | null {
  const titleField = query.match(/\bintitle:"([^"]+)"/i)?.[1];
  const authorField = query.match(/\binauthor:"([^"]+)"/i)?.[1];
  // Field-qualified author searches and ISBNs have their own lookup paths.
  if (!titleField && /\b(?:inauthor|intitle|inpublisher|subject|isbn):/i.test(query)) return null;
  const title = (titleField ?? query).trim();
  const queryKey = searchKey(title);
  if (queryKey.length < 2) return null;
  const words = queryKey.split(' ');
  const titleKeys = [queryKey];
  if (!titleField) {
    // The first part can be a complete title followed by a reader's author filter.
    for (let count = 1; count <= 5 && count < words.length; count++) {
      const prefix = words.slice(0, -count).join(' ');
      if (prefix.length >= 2) titleKeys.push(prefix);
    }
  }
  return { title, queryKey, titleKeys, authorKey: authorField && searchKey(authorField) };
}

function readingTitle(book: ReadingEdition) {
  return searchKey(stripCatalogSeriesPosition(book.volumeInfo.title ?? ''));
}

function isSearchableReadingEdition(book: ReadingEdition) {
  return Boolean(book.volumeInfo?.title && book.volumeInfo.authors?.some(author => author.trim())) &&
    (isEnglishBookLanguage(book.volumeInfo.language) || unknownSeriesLanguage(book.volumeInfo.language)) &&
    !audioEditionPenalty(book) && !isCatalogSupplement(book) && !isCatalogCollection(book) && !isCatalogAdaptation(book);
}

export function matchesSeriesSearch(book: ReadingEdition, search: Search) {
  if (!isSearchableReadingEdition(book)) return false;
  const title = readingTitle(book);
  if (!title || !search.titleKeys.includes(title)) return false;
  const authorKey = search.authorKey ?? search.queryKey.slice(title.length).trim().replace(/^by\s+/, '');
  if (!authorKey) return title === search.queryKey;
  const terms = authorKey.split(' ');
  return (book.volumeInfo.authors ?? []).some(name => {
    const words = searchKey(normalizeCatalogAuthor(name)).split(' ');
    return terms.every(term => words.some(word => word.startsWith(term)));
  });
}

export function shouldTryTitleSearch(books: ReadingEdition[], search: Search) {
  if (search.queryKey.split(' ').length < 2 || books.some(book => matchesSeriesSearch(book, search))) return false;
  if (search.authorKey) return true;
  // Ordinary author and partial title searches already have useful results.
  return !books.some(book => isSearchableReadingEdition(book) && (
    readingTitle(book).startsWith(`${search.queryKey} `) ||
    book.volumeInfo.authors?.some(name => {
      const author = searchKey(normalizeCatalogAuthor(name));
      return author === search.queryKey || author.startsWith(`${search.queryKey} `);
    })
  ));
}

export async function readCachedSeriesSearch<T extends ReadingEdition>(admin: SupabaseClient, search: Search) {
  try {
    const { data, error } = await admin.rpc('novori_search_cached_series_editions', { p_titles: search.titleKeys });
    if (error || !Array.isArray(data)) return [];
    const books = new Map<string, T>();
    for (const { metadata } of data) {
      const book = metadata as T | null;
      if (!book || !/^[\w-]{1,200}$/.test(book.id) || books.has(book.id) || !matchesSeriesSearch(book, search)) continue;
      const isbns = [book.source?.isbn13, ...(book.volumeInfo.industryIdentifiers ?? []).map(row => row.identifier)];
      if (isbns.some(seriesIsbnKey)) books.set(book.id, book);
    }
    return [...books.values()];
  } catch {
    // A catalog read failure cannot interrupt the regular ranked search.
    return [];
  }
}
