import React from 'react';
import renderer, { act } from 'react-test-renderer';
import { useBookSearchResults } from '../src/hooks/use-book-search-results';
import { resolveSearchSeriesSelection } from '../src/lib/series-book-selection';
import { searchNovoriBooks, hasMoreBookSearchResults, mergeBookSearchPages } from '../src/lib/book-search';

jest.mock('../src/lib/series-book-selection', () => ({ resolveSearchSeriesSelection:jest.fn() }));

jest.mock('../src/lib/book-search', () => ({
  BOOK_SEARCH_PAGE_SIZE:40,
  searchNovoriBooks:jest.fn(),
  hasMoreBookSearchResults:jest.fn(),
  mergeBookSearchPages:jest.fn((before,more)=>[...new Map([...before,...more].map(book=>[book.id,book])).values()]),
}));

let component, current;
function Picker({ visible = true, query, mode }) {
  current = useBookSearchResults(visible, query, mode);
  return null;
}
const book = id => ({id,volumeInfo:{title:id}});
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  jest.useFakeTimers();
  jest.clearAllMocks();
  hasMoreBookSearchResults.mockImplementation((_q,offset)=>offset<80);
});
afterEach(async () => {
  await act(async()=>component?.unmount());
  component=undefined;
  jest.useRealTimers();
});
async function open(query, mode) {
  await act(async()=>{component=renderer.create(<Picker query={query} mode={mode}/>);});
  await act(async()=>jest.advanceTimersByTime(240));
}

test('pickers fetch the next page on request and keep the selected reading IDs on the resulting cards',async()=>{
  searchNovoriBooks.mockResolvedValueOnce([book('existing')]).mockResolvedValueOnce([book('existing'),book('new-printing')]);
  await open('Jane Writer');
  expect(current.results.map(row=>row.id)).toEqual(['existing']);
  expect(current.pagination.hasMore).toBe(true);
  await act(async()=>{current.pagination.loadMore();current.pagination.loadMore();});
  expect(current.results.map(row=>row.id)).toEqual(['existing','new-printing']);
  expect(current.pagination.hasMore).toBe(false);
  expect(searchNovoriBooks.mock.calls.map(([query,offset])=>[query,offset])).toEqual([['Jane Writer',0],['Jane Writer',40]]);
  expect(mergeBookSearchPages).toHaveBeenCalledTimes(1);
});

test('the direct author path retains its intent when a page fails and is retried',async()=>{
  searchNovoriBooks.mockResolvedValueOnce([book('original')]).mockRejectedValueOnce(Error('offline')).mockResolvedValueOnce([book('other')]);
  await open('Jane Writer','author');
  await act(async()=>current.pagination.loadMore());
  expect(current.results.map(row=>row.id)).toEqual(['original']);
  expect(current.pagination.pageError).toBe(true);
  await act(async()=>current.pagination.loadMore());
  expect(current.results.map(row=>row.id)).toEqual(['original','other']);
  expect(current.pagination.pageError).toBe(false);
  expect(searchNovoriBooks.mock.calls.map(([,offset,options])=>[offset,options.mode])).toEqual([[0,'author'],[40,'author'],[40,'author']]);
});

test('a late page cannot overwrite results after a picker switches queries',async()=>{
  let resolveOldPage;
  searchNovoriBooks.mockResolvedValueOnce([book('old')])
    .mockImplementationOnce(()=>new Promise(resolve=>{resolveOldPage=resolve;}))
    .mockResolvedValueOnce([book('current')]);
  await open('Jane Writer');
  await act(async()=>current.pagination.loadMore());
  await act(async()=>component.update(<Picker query="New title"/>));
  await act(async()=>jest.advanceTimersByTime(240));
  await act(async()=>resolveOldPage([book('late')]));
  expect(current.results.map(row=>row.id)).toEqual(['current']);
});

test('a picker waits for the verified reading edition and can retry after a failure',async()=>{
  const row = {...book('publisher-record'),novoriWork:{series:{id:51,bookId:204}}};
  const correct = {...book('series-edition'),novoriWork:{series:row.novoriWork.series,resolvedSeriesEdition:true}};
  searchNovoriBooks.mockResolvedValueOnce([row]);
  resolveSearchSeriesSelection.mockRejectedValueOnce(Error('offline')).mockResolvedValueOnce(correct);
  await open('Well of Ascension');
  const choose = jest.fn();
  await act(async()=>current.selectResult(row,choose));
  expect(choose).not.toHaveBeenCalled();
  expect(current.selectionError).toMatch(/Tap the book to try again/);
  await act(async()=>current.selectResult(row,choose));
  expect(choose).toHaveBeenCalledWith(correct);
  expect(current.results).toEqual([correct]);
});

test('a verification that finishes after the picker is closed cannot change the draft',async()=>{
  const row = {...book('publisher-record'),novoriWork:{series:{id:52,bookId:205}}};
  searchNovoriBooks.mockResolvedValueOnce([row]);
  let finish;
  resolveSearchSeriesSelection.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
  await open('New title');
  const choose = jest.fn();
  await act(async()=>current.selectResult(row,choose));
  expect(current.selectingBookId).toBe('publisher-record');
  await act(async()=>component.update(<Picker query="New title" visible={false}/>));
  await act(async()=>finish(book('resolved')));
  expect(choose).not.toHaveBeenCalled();
});
