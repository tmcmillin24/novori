const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ts = require('typescript');
const React = require('react');
const { displayBookTitle } = require('../src/lib/book-title');

test('tapping the rendered search card keeps its verified edition ID and does not request re-canonicalization', () => {
 const source = fs.readFileSync(path.join(__dirname, '../src/app/(tabs)/discover.tsx'), 'utf8');
 const start = source.indexOf('const DiscoverBookCard = memo(');
 const end = source.indexOf('const DiscoverReaderCard = memo(', start);
 const code = ts.transpileModule(source.slice(start, end) + '\nexports.Card = DiscoverBookCard;', {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
 }).outputText;
 const exports = {};
 vm.runInNewContext(code, {
  exports, React, memo: fn => fn, useSyncExternalStore() {}, subscribeBookPublications() {}, getPublicationVersion() {},
  getBookPublication: () => ({}), getNovoriSearchBookCover: () => 'https://art/catching-fire.jpg', displayBookTitle,
  Pressable: 'Pressable', View: 'View', Text: 'Text', BookSearchRatings: 'BookSearchRatings', BookCoverImage: 'BookCoverImage', Ionicons: 'Ionicons',
 });
 const open = jest.fn();
 const item = { id: 'nv_verified', novoriWork: { hardcoverRating: 4.29, hardcoverRatingsCount: 7348 }, volumeInfo: { title: 'Catching Fire', authors: ['Suzanne Collins'], industryIdentifiers: [{ type: 'ISBN_13', identifier: '9780439023498' }] } };
 const card = exports.Card({ item, styles: {}, goldColor: '#b09050', onOpenBook: open });
 card.props.onPress();
 expect(open).toHaveBeenCalledWith('nv_verified', expect.objectContaining({ canonicalizeWork: false, title: 'Catching Fire', isbn: '9780439023498', coverUrl: 'https://art/catching-fire.jpg', rating: 4.29, ratingsCount: 7348 }));
});

test('Discover and the author page share the verified series route and defer an early tap', () => {
 const { readSearchOpening, searchResultOpening, searchSeriesOpening } = require('../src/lib/discover-book-opening');
 const discover = fs.readFileSync(path.join(__dirname, '../src/app/(tabs)/discover.tsx'), 'utf8');
 const author = fs.readFileSync(path.join(__dirname, '../src/app/author/[name].tsx'), 'utf8');
 const cardStart = discover.indexOf('const DiscoverBookCard = memo(');
 const cardEnd = discover.indexOf('const DiscoverReaderCard = memo(', cardStart);
 const discoverOpenStart = discover.indexOf('  const openBook =');
 const discoverOpenEnd = discover.indexOf('  function openTrendingBook', discoverOpenStart);
 const authorOpenStart = author.indexOf('  function openBook(result: AuthorBookResult)');
 const authorOpenEnd = author.indexOf('  function renderBook', authorOpenStart);
 const compile = code => ts.transpileModule(code, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
 }).outputText;
 const router = { push:jest.fn() };
 const common = {
  router, searchResultOpening, searchSeriesOpening, getNovoriSearchBookCover: () => 'https://covers/unverified',
  getNovoriSearchBookIsbn: () => '9781250318572',
 };
 const discovery = {};
 vm.runInNewContext(compile(discover.slice(cardStart,cardEnd) + discover.slice(discoverOpenStart,discoverOpenEnd) +
   '\nexports.openBook = openBook; exports.Card = DiscoverBookCard;'), {
  ...common,exports:discovery,React,memo:fn=>fn,useCallback:fn=>fn,
  activeBookSearch:{current:''},recentSearches:{remember:jest.fn()},
  useSyncExternalStore() {},subscribeBookPublications() {},getPublicationVersion() {},
  getBookPublication:()=>({}),displayBookTitle,
  Pressable:'Pressable',View:'View',Text:'Text',BookSearchRatings:'BookSearchRatings',BookCoverImage:'BookCoverImage',Ionicons:'Icon',
 });
 const catalog = {};
 vm.runInNewContext(compile(author.slice(authorOpenStart,authorOpenEnd)+'\nexports.openBook = openBook;'),{...common,exports:catalog});
 const title = 'The Well of Ascension';
 const book = {
  id:'isbn-db-alternate', volumeInfo:{title,authors:['Brandon Sanderson']},
  novoriWork:{hardcoverRating:4.39,hardcoverRatingsCount:3512,resolvedSeriesEdition:false,
    series:{id:51,bookId:204,name:'The Original Trilogy',position:2,isbns:['9781250868299']}},
 };
 discovery.Card({item:book,styles:{},goldColor:'#b09050',onOpenBook:discovery.openBook}).props.onPress();
 catalog.openBook({book,rating:4.39,ratingsCount:3512});
 expect(router.push.mock.calls.map(([route])=>route.params.source)).toEqual(['discover','author']);
 for (const [route] of router.push.mock.calls) {
  expect(route).toMatchObject({pathname:'/book/[id]',params:{
    id:'hc_series_204',seriesLookupId:'51',seriesPreviewName:'The Original Trilogy',
    clickedTitle:title,clickedRating:'4.39',clickedRatingsCount:'3512',
  }});
  expect(route.params).not.toHaveProperty('coverUrl');
 }
 const preview = {
   ...book, novoriWork:undefined, novoriSearch:{pendingKey:'pending:search',verifySeries:true},
 };
 discovery.Card({item:preview,styles:{},goldColor:'#b09050',onOpenBook:discovery.openBook}).props.onPress();
 catalog.openBook({book:preview,rating:null,ratingsCount:null});
 for (const [route] of router.push.mock.calls.slice(-2)) {
   expect(route.params).toMatchObject({clickedTitle:title,searchOpeningKey:expect.any(String)});
   expect(readSearchOpening(route.params.searchOpeningKey)).toBe(preview);
   expect(route.params).not.toHaveProperty('seriesLookupId');
 }
});
