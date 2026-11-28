const { searchSeriesOpening } = require('../src/lib/discover-book-opening');
const { readNovoriSeriesBook, resolveSearchBookForOpening, resolveSearchSeriesSelection } = require('../src/lib/series-book-selection');
const { supabase } = require('../src/lib/supabase');
const { peekNovoriBookSearch, searchNovoriBookWorkMetadata } = require('../src/lib/book-search');

jest.mock('../src/lib/book-search', () => ({
  peekNovoriBookSearch: jest.fn(),
  resolvePendingSearchBook: jest.fn(async book => book),
  getNovoriSearchBookIsbn: () => '9781250318572',
  searchNovoriBookWorkMetadata: jest.fn(async () => []),
}));
jest.mock('../src/lib/supabase', () => ({ supabase: { functions: { invoke: jest.fn() } } }));

const title = 'The Well of Ascension';
const authors = ['Brandon Sanderson'];
const series = { id:51, bookId:204, name:'The Original Trilogy', position:2, isbns:['9781250868299'] };
const alternate = {
  id:'isbn-db-alternate', volumeInfo:{title, authors,language:'en'},
  novoriWork:{
    key:'hardcover:204', hardcoverBookId:204, canonicalTitle:'the well of ascension', primaryAuthor:'brandon sanderson',
    hardcoverRating:4.39, hardcoverRatingsCount:3512, googleBookIds:['isbn-db-alternate'], isbns:series.isbns, series,
    canonicalCoverUrl:'https://covers/alternate',
  },
};
const edition = {
  id:'resolved-reading-edition',
  volumeInfo:{
    title, authors, pageCount:816, language:'en',
    industryIdentifiers:[{type:'ISBN_13',identifier:'9781250868299'}],
    imageLinks:{thumbnail:'https://covers/series-edition'},
  },
};

beforeEach(() => {
  jest.clearAllMocks();
});

test('Discover and the author catalog use the series opening route and the same edition as book pickers', async () => {
  expect(searchSeriesOpening(alternate.novoriWork.series)).toEqual({
    id:'hc_series_204', seriesLookupId:'51', seriesPreviewName:'The Original Trilogy',
    seriesPreviewPosition:'2', seriesLookupIsbns:'9781250868299',
  });
  // A search card can already have the clean title without its verified reading edition.
  peekNovoriBookSearch.mockReturnValue([alternate]);
  supabase.functions.invoke.mockResolvedValueOnce({data:{book:edition}});
  const [opening, attachment] = await Promise.all([
    readNovoriSeriesBook({seriesId:51, bookId:204, seriesName:series.name, member:{title,authors,isbns:series.isbns}}),
    resolveSearchSeriesSelection(alternate),
  ]);
  expect(opening.value).toEqual(edition);
  expect(attachment.id).toBe(opening.value.id);
  expect(attachment.volumeInfo).toEqual(edition.volumeInfo);
  expect(attachment.novoriWork).toMatchObject({hardcoverRating:4.39,hardcoverRatingsCount:3512,
    resolvedSeriesEdition:true,googleBookIds:['isbn-db-alternate','resolved-reading-edition']});
  expect(attachment.novoriWork.canonicalCoverUrl).toBeUndefined();
  expect(supabase.functions.invoke).toHaveBeenCalledTimes(1);
  expect(supabase.functions.invoke).toHaveBeenCalledWith('hardcover-series',expect.objectContaining({
    body:{mode:'resolve-edition',seriesId:51,bookId:204},
  }));
});

test('a failed verified lookup cannot attach the unresolved publisher record', async () => {
  const open = jest.fn(async () => ({value:null,fromCache:false}));
  await expect(resolveSearchSeriesSelection(alternate,open)).rejects.toThrow('Could not verify this series edition.');
  expect(open).toHaveBeenCalledTimes(1);
});

test('an explicitly selected ISBN remains on its own edition', async () => {
  const exact = {...alternate, novoriWork:undefined};
  const open = jest.fn();
  expect(await resolveSearchSeriesSelection(exact,open)).toBe(exact);
  expect(searchSeriesOpening(exact.novoriWork?.series)).toEqual({});
  expect(open).not.toHaveBeenCalled();
});

test('metadata fallback cannot cache an unresolved printing as the series reading edition', async () => {
  const anotherSeries = {...series,id:71,bookId:87};
  const unresolved = {...alternate,novoriWork:{...alternate.novoriWork,series:anotherSeries}};
  peekNovoriBookSearch.mockReturnValue([unresolved]);
  searchNovoriBookWorkMetadata.mockResolvedValueOnce([unresolved]);
  supabase.functions.invoke.mockResolvedValueOnce({data:{book:null}});
  await expect(resolveSearchSeriesSelection(unresolved)).rejects.toThrow('Could not verify this series edition.');
  supabase.functions.invoke.mockResolvedValueOnce({data:{book:edition}});
  expect((await resolveSearchSeriesSelection(unresolved)).id).toBe(edition.id);
});

test('a ready catalog result and a later series tap share a verified edition with zero provider calls', async () => {
  const anotherSeries = {...series,id:72,bookId:88};
  const ready = {...edition,novoriWork:{...alternate.novoriWork,series:anotherSeries,resolvedSeriesEdition:true}};
  expect(await resolveSearchSeriesSelection(ready)).toBe(ready);
  const opening = await readNovoriSeriesBook({
    seriesId:72,bookId:88,seriesName:anotherSeries.name,member:{title,authors,isbns:anotherSeries.isbns},
  });
  expect(opening).toMatchObject({value:{id:ready.id},fromCache:true});
  expect(supabase.functions.invoke).not.toHaveBeenCalled();
});

test('a slow or failed ratings batch cannot send a labeled printing to the alternate record', async () => {
  const candidate = {
    ...alternate, id:'cold-series-alternate',
    novoriSearch:{verifySeries:true},
    volumeInfo:{...alternate.volumeInfo,title:title + ': Book Two of Mistborn'},
    novoriWork:{...alternate.novoriWork,series:undefined},
  };
  const correct = {id:204,title,authors,position:2,isbns:series.isbns};
  supabase.functions.invoke.mockResolvedValueOnce({error:new Error('temporarily unavailable')});
  await expect(resolveSearchBookForOpening(candidate)).rejects.toThrow('temporarily unavailable');
  supabase.functions.invoke.mockResolvedValueOnce({data:{
    series:{id:51,name:series.name,slug:'the-mistborn-saga-the-original-trilogy'},books:[correct],
  }});
  const checked = await resolveSearchBookForOpening(candidate);
  expect(checked).toMatchObject({volumeInfo:{title},novoriWork:{series,hardcoverRating:null}});
  expect(searchSeriesOpening(checked.novoriWork.series).id).toBe('hc_series_204');
  expect(supabase.functions.invoke).toHaveBeenLastCalledWith('hardcover-series', expect.objectContaining({
    body:expect.objectContaining({title,authors,googleBookId:candidate.id}),
  }));
});
