import { test, expect, jest } from '@jest/globals';
import { createBookWorkDetails, applyBookWorkDetails, resolveMissingBookSynopsis } from '../src/lib/book-work-details';
import type { GoogleBookSearchItem } from '../src/lib/book-search';
const book = (id: string, pages: number, author = 'Frank Herbert'): GoogleBookSearchItem => ({ id, source: { provider: 'isbndb' }, volumeInfo: { title: 'Dune', authors: [author], language: 'en', pageCount: pages, publishedDate: '2020-01-01', description: `Description ${id}`, imageLinks: { thumbnail: `https://covers/${id}` }, industryIdentifiers: [{ type: 'ISBN_13', identifier: id }] } });
test('trending, search, series and saved editions share work details while retaining every cover and identity', async () => {
 const representative = book('search', 412);
 const search = jest.fn(async () => [representative]);
 const reader = createBookWorkDetails(search);
 const editions = ['trending', 'search', 'series', 'library'].map(id => book(id, 600));
 const results = await Promise.all(editions.map(edition => reader.resolve(edition)));
 for (let i = 0; i < results.length; i++) {
  expect(results[i].volumeInfo.pageCount).toBe(600);
  expect(results[i].volumeInfo.description).toBe(editions[i].volumeInfo.description);
  expect(results[i].novoriDetails).toEqual({ bookId: 'search', isbns: ['search'] });
  expect(results[i].id).toBe(editions[i].id);
  expect(results[i].volumeInfo.imageLinks).toEqual(editions[i].volumeInfo.imageLinks);
  expect(results[i].volumeInfo.industryIdentifiers).toEqual(editions[i].volumeInfo.industryIdentifiers);
  expect(editions[i].volumeInfo.pageCount).toBe(600);
 }
 expect(search).toHaveBeenCalledTimes(1);
 await reader.resolve(book('another', 800));
 expect(search).toHaveBeenCalledTimes(1);
});
test('completed title search primes details without another search', async () => {
 const search = jest.fn(async () => []);
 const reader = createBookWorkDetails(search);
 reader.remember('DUNE', [book('correct', 412)]);
 expect((await reader.resolve(book('trending', 600))).volumeInfo.pageCount).toBe(600);
 expect(search).not.toHaveBeenCalled();
});
test('search updates replace cached work details without touching edition caches', async () => {
 const reader = createBookWorkDetails(async () => []);
 reader.remember('Dune', [book('correct', 412)]);
 reader.remember('Dune', [book('updated', 420)]);
 expect((await reader.resolve(book('trending', 600))).volumeInfo.pageCount).toBe(600);
});
test.each(['Other Author', 'Frank Herbert'])('wrong author, language, collection and missing matches cannot overwrite details: %s', async author => {
 const edition = book('original', 412);
 const candidate = book('wrong', 900, author);
 if (author === 'Frank Herbert') candidate.volumeInfo.language = 'es';
 expect(applyBookWorkDetails(edition, candidate)).toBe(edition);
 expect(await createBookWorkDetails(async () => [candidate]).resolve(edition)).toBe(edition);
 const collection = { ...candidate, volumeInfo: { ...candidate.volumeInfo, title: 'Dune (Box Set)' } };
 expect(applyBookWorkDetails(edition, collection)).toBe(edition);
});
test('provider failures retain cached detail metadata and can retry', async () => {
 const search = jest.fn<() => Promise<GoogleBookSearchItem[]>>().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([book('good', 412)]);
 const reader = createBookWorkDetails(search);
 expect((await reader.resolve(book('original', 600))).volumeInfo.pageCount).toBe(600);
 expect((await reader.resolve(book('original', 600))).volumeInfo.pageCount).toBe(600);
});

test('a blank synopsis falls back to another verified edition without replacing edition metadata', async () => {
 const original = book('original', 550);
 original.volumeInfo.description = '<p>&nbsp;</p>';
 const first = book('first-result', 300);
 first.volumeInfo.description = undefined;
 const donor = book('with-synopsis', 800);
 const result = await createBookWorkDetails(async () => [first, donor]).resolve(original);
 expect(result.id).toBe(original.id);
 expect(result.volumeInfo).toEqual({...original.volumeInfo, description:donor.volumeInfo.description});
 expect(original.volumeInfo.description).toBe('<p>&nbsp;</p>');
});

test('alternate synopses reject audio, translations, adaptations and different authors', async () => {
 const original = book('original', 550);
 original.volumeInfo.description = undefined;
 const audio = {...book('audio', 0), novoriEdition:{format:'audio'}};
 const translated = book('translation', 700);
 translated.volumeInfo.language = 'es';
 const adapted = book('adaptation', 30);
 adapted.volumeInfo.subtitle = 'Graphic Novel';
 const other = book('other', 600, 'Another Author');
 const result = await createBookWorkDetails(async () => [audio, translated, adapted, other]).resolve(original);
 expect(result.volumeInfo.description).toBeUndefined();
});

test('preserves an untagged selected edition and recovers a synopsis available only in a sibling detail', async () => {
 const original = book('original', 550);
 original.volumeInfo.language = undefined;
 original.volumeInfo.description = undefined;
 const sparse = book('sibling', 300);
 sparse.volumeInfo.description = undefined;
 const full = book('sibling', 300);
 const unrelated = book('other', 700, 'Other');
 const detail = jest.fn(async () => full);
 const result = await resolveMissingBookSynopsis(original, {search: async () => [unrelated, sparse], detail});
 expect(detail.mock.calls).toEqual([['sibling']]);
 expect(result).toEqual({...original, volumeInfo:{...original.volumeInfo, description:full.volumeInfo.description}});
 expect((await createBookWorkDetails(async () => [full]).resolve(original))).toEqual(result);
});

test('a verified author result can supply the work title and rating without changing a saved printing', async () => {
 const original = book('saved-edition', 638);
 original.volumeInfo.title = 'Dune: Book One of the Chronicles';
 const representative = book('catalog-edition', 412);
 representative.novoriWork = {
  key: 'hardcover:72', canonicalTitle: 'dune', primaryAuthor: 'frank herbert',
  hardcoverBookId: 72, googleBookIds: ['catalog-edition', 'saved-edition'], isbns: ['9780441172719'],
  hardcoverRating: 4.4, hardcoverRatingsCount: 2800, canonicalCoverUrl: 'https://covers/canonical',
 };
 const search = jest.fn(async () => []);
 const reader = createBookWorkDetails(search);
 reader.rememberVerified([representative]);
 const result = await reader.resolve(original);
 expect(result).toMatchObject({id:'saved-edition',volumeInfo:{title:'Dune',pageCount:638},
  novoriWork:{hardcoverBookId:72,hardcoverRating:4.4,hardcoverRatingsCount:2800}});
 expect(result.volumeInfo.industryIdentifiers).toEqual(original.volumeInfo.industryIdentifiers);
 expect(result.volumeInfo.imageLinks).toEqual(original.volumeInfo.imageLinks);
 expect(result.novoriWork?.canonicalCoverUrl).toBeUndefined();
 expect(search).not.toHaveBeenCalled();
 expect(reader.peek({...original,id:'unlinked'})).toBeNull();
 expect(reader.peek({...original,volumeInfo:{...original.volumeInfo,authors:['Another Author']}})).toBeNull();
 expect(reader.peek({...original,volumeInfo:{...original.volumeInfo,subtitle:'Graphic Novel'}})).toBeNull();
});
