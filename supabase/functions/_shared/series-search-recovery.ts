import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { audioEditionPenalty, cleanCatalogBookTitle, isCatalogAdaptation, isCatalogCollection, isCatalogSupplement,
  normalizeCatalogAuthor, stripCatalogSeriesPosition } from './book-edition-metadata.ts';
import { isEnglishBookLanguage } from './book-language.ts';
import { seriesIsbnKey, unknownSeriesLanguage, type ReadingEdition } from './series-reading-edition.ts';

const searchKey = (value: string) => value.normalize('NFKD').toLowerCase()
  .replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const withoutParenthetical = (title: string) => title.replace(/\s+\([^()]+\)\s*$/, '');

type TitlePrefix = { title: string; key: string; remaining: string[] };
type Search = { title: string; queryKey: string; authorKey?: string; titleKeys: string[]; prefixes: TitlePrefix[] };
const connectingWords = new Set(['a', 'an', 'and', 'as', 'at', 'by', 'for', 'from', 'in', 'of', 'on', 'or', 'the', 'to', 'with', 'without']);

export function seriesSearchQuery(query: string): Search | null {
  const titleField = query.match(/\bintitle:"([^"]+)"/i)?.[1];
  const authorField = query.match(/\binauthor:"([^"]+)"/i)?.[1];
  // Field-qualified author searches and ISBNs have their own lookup paths.
  if (!titleField && /\b(?:inauthor|intitle|inpublisher|subject|isbn):/i.test(query)) return null;
  const title = (titleField ?? query).trim();
  const queryKey = searchKey(title);
  if (queryKey.length < 2) return null;
  const prefixes: TitlePrefix[] = [];
  const words = [...title.matchAll(/\S+/g)];
  if (!titleField) {
    // The first part can be a complete title followed by a reader's author filter.
    for (let count = 1; count <= 5 && count < words.length; count++) {
      const boundary = words[words.length - count].index;
      const prefix = title.slice(0, boundary).trimEnd();
      const key = searchKey(prefix);
      const remaining = searchKey(title.slice(boundary)).split(' ').filter(Boolean);
      if (key.length >= 2 && key !== queryKey && remaining.length) prefixes.push({ title: prefix, key, remaining });
    }
  }
  const titleKeys = [...new Set([queryKey, searchKey(withoutParenthetical(title)), ...prefixes.map(prefix => prefix.key)])].slice(0, 6);
  return { title, queryKey, titleKeys, prefixes, authorKey: authorField && searchKey(authorField) };
}

function readingTitle(book: ReadingEdition) {
  return searchKey(cleanCatalogBookTitle(stripCatalogSeriesPosition(book.volumeInfo.title ?? '')));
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
  if (books.some(book => matchesSeriesSearch(book, search))) return false;
  if (search.authorKey) return true;
  if (search.queryKey.split(' ').length < 2) return false;
  // Ordinary author and partial title searches already have useful results.
  return !books.some(book => isSearchableReadingEdition(book) && (
    readingTitle(book).startsWith(`${search.queryKey} `) ||
    book.volumeInfo.authors?.some(name => {
      const author = searchKey(normalizeCatalogAuthor(name));
      return author === search.queryKey || author.startsWith(`${search.queryKey} `);
    })
  ));
}

export function scopedSeriesSearchTitles(books: ReadingEdition[], search: Search) {
  const returnedTitles = new Set(books.filter(isSearchableReadingEdition).map(readingTitle));
  const known = search.prefixes.find(prefix => returnedTitles.has(prefix.key));
  const afterBy = search.prefixes.find(prefix => prefix.remaining[0] === 'by' &&
    prefix.remaining.length > 1 && !connectingWords.has(prefix.remaining[1]));
  const twoNameWords = search.prefixes.find(prefix => prefix.key.length >= 4 &&
    !connectingWords.has(prefix.key.split(' ').at(-1)!) && prefix.remaining.length === 2 &&
    prefix.remaining.every(word => /^[a-z]{2,}$/.test(word) && !connectingWords.has(word)));
  // Without a known title, test the common two-word author suffix. A reader
  // may instead have entered an entire title, so keep that lookup available.
  const split = known ?? afterBy ?? twoNameWords;
  return split ? [split.title, search.title] : [search.title];
}

export function searchMatchedEdition<T extends ReadingEdition>(book: T, search: Search): T | null {
  if (!isSearchableReadingEdition(book)) return null;
  if (matchesSeriesSearch(book, search)) return book;
  const title = book.volumeInfo.title!;
  const alias = withoutParenthetical(title);
  if (alias === title) return null;
  const candidate = { ...book, novoriEdition: { ...book.novoriEdition, originalTitle: book.novoriEdition?.originalTitle ?? title },
    volumeInfo: { ...book.volumeInfo, title: alias } };
  return matchesSeriesSearch(candidate, search) ? candidate : null;
}

export async function readVerifiedCatalogSearch<T extends ReadingEdition>(admin: SupabaseClient, search: Search) {
  try {
    const { data, error } = await admin.rpc('novori_search_verified_catalog_editions', { p_titles: search.titleKeys });
    if (error || !Array.isArray(data)) return [];
    const books = new Map<string, T>();
    for (const { metadata } of data) {
      const book = metadata as T | null;
      if (!book?.volumeInfo || !/^[\w-]{1,200}$/.test(book.id) || books.has(book.id)) continue;
      const isbns = [book.source?.isbn13, ...(book.volumeInfo.industryIdentifiers ?? []).map(row => row.identifier)];
      if (!isbns.some(seriesIsbnKey)) continue;
      const candidate = searchMatchedEdition(book, search);
      if (candidate) books.set(book.id, candidate);
    }
    return [...books.values()];
  } catch {
    // A catalog read failure cannot interrupt the regular ranked search.
    return [];
  }
}
