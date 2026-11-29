const fs=require('fs'),path=require('path'),vm=require('vm'),ts=require('typescript');
const source=fs.readFileSync(path.join(__dirname,'../src/app/(tabs)/discover.tsx'),'utf8');
function context(){
 const h={BOOK_SEARCH_PAGE_SIZE:40,latestRequestRef:{current:1},initialBookSearchPending:{current:null},activeBookSearch:{current:''},nextBookPage:{current:40},books:[],loading:false,error:'',visible:10,console,exports:{}};
 h.setBooks=rows=>{h.books=rows;};h.setLoading=value=>{h.loading=value;};h.setError=value=>{h.error=value;};h.setVisibleBookCount=value=>{h.visible=value;};return h;
}
test('Discover shows previews without waiting and ignores enrichment after leaving',async()=>{
 const h=context();let finish,publish;
 h.searchNovoriBooks=jest.fn((_term,_page,options)=>{publish=options.onProgress;return new Promise(resolve=>{finish=resolve;});});
 const start=source.indexOf('  async function performSearch('),end=source.indexOf('  async function loadMoreBooks()',start);
 vm.runInNewContext(ts.transpileModule(source.slice(start,end)+'\nexports.search=performSearch;',{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,h);
 const request=h.exports.search('novel',1);
 publish([{id:'preview'}]);expect(h.books).toEqual([{id:'preview'}]);expect(h.loading).toBe(false);
 h.latestRequestRef.current++;h.books=[];
 publish([{id:'late-preview'}]);finish([{id:'late-final'}]);await request;
 expect(h.books).toEqual([]);
});
test('returning to Discover preserves results and request state while dismissing the keyboard',()=>{
 const h=context();h.books=[{id:'searched'}];h.query='old query';h.loading=false;
 h.discoverSearchInputRef={current:{blur:jest.fn()}};h.Keyboard={dismiss:jest.fn()};h.setDiscoverSearchFocused=jest.fn();
 const start=source.indexOf('        discoverSearchInputRef.current?.blur();'),end=source.indexOf('        let active =',start);
 vm.runInNewContext(ts.transpileModule(source.slice(start,end),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,h);
 expect(h.query).toBe('old query');expect(h.books).toEqual([{id:'searched'}]);expect(h.latestRequestRef.current).toBe(1);
 expect(h.Keyboard.dismiss).toHaveBeenCalled();
});
test('explicit Discover reset cancels pending search and restores the existing feed',()=>{
 const h=context();h.books=[{id:'searched'}];h.query='old query';h.loading=true;
 h.debounceTimerRef={current:123};h.clearTimeout=jest.fn();h.setQuery=value=>{h.query=value;};
 h.trendingBooks=[{id:'trending'}];h.recentReleases=[{id:'recent'}];
 const start=source.indexOf('  function clearBookSearch()'),end=source.indexOf('  function clearActiveSearch()',start);
 vm.runInNewContext(ts.transpileModule(source.slice(start,end)+'\nclearBookSearch();',{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,h);
 expect(h.query).toBe('');expect(h.books).toEqual([]);expect(h.latestRequestRef.current).toBe(2);
 expect(h.trendingBooks).toEqual([{id:'trending'}]);expect(h.recentReleases).toEqual([{id:'recent'}]);
});

test('a completed Discover search skips the typing delay and a duplicate read', async () => {
 const h = context();
 const cached = [{id:'cached-book'}];
 Object.assign(h, {
  query:'cached query', discoverMode:'books', debounceTimerRef:{current:null},
  AUTO_BOOK_SEARCH_MIN_LENGTH:4, BOOK_SEARCH_DELAY_MS:700, peekNovoriBookSearch:jest.fn(() => cached),
  useEffect:effect => effect(), setTimeout:jest.fn(), searchNovoriBooks:jest.fn(),
 });
 const start = source.indexOf('  useEffect(() => {\\n    if (\\n      debounceTimerRef.current');
 const end = source.indexOf('  useEffect(() => {', start + 1);
 const runStart = source.indexOf('  async function performSearch(');
 const runEnd = source.indexOf('  async function loadMoreBooks()', runStart);
 vm.runInNewContext(ts.transpileModule(source.slice(runStart, runEnd) + source.slice(start, end), {
  compilerOptions:{module:ts.ModuleKind.CommonJS},
 }).outputText, h);
 expect(h.books).toEqual(cached);
 expect(h.activeBookSearch.current).toBe('cached query');
 expect(h.initialBookSearchPending.current).toBeNull();
 expect(h.loading).toBe(false);
 expect(h.setTimeout).not.toHaveBeenCalled();
 expect(h.searchNovoriBooks).not.toHaveBeenCalled();
});

test.each([
 ['trending', 'loadTrendingBooks', 'loadRecentReleases', 'setTrendingBooks', 'setTrendingLoading', 'setTrendingError'],
 ['recent', 'loadRecentReleases', 'refreshDiscoverData', 'setRecentReleasePool', 'setRecentReleasesLoading', 'setRecentReleasesError'],
])('%s starts its refresh while the saved feed is still being read', async (kind, load, next, setCards, setBusy, setError) => {
 let restore, respond;
 const disk = new Promise(resolve => { restore = resolve; });
 const response = new Promise(resolve => { respond = resolve; });
 const invoke = jest.fn(() => response);
 const saved = [{id:1}], fresh = [{id:2}];
 const h = {
   exports:{}, console, trendingFeedRequest:{current:0}, recentFeedRequest:{current:0},
   discoverSessionCache:{}, supabase:{functions:{invoke}}, readValidatedDiscovery:jest.fn(() => disk),
   prepareDiscovery:jest.fn(async (_kind, books) => books),
   [setCards]:jest.fn(), [setBusy]:jest.fn(), [setError]:jest.fn(),
 };
 const start = source.indexOf('  async function ' + load + '(');
 const end = source.indexOf('  async function ' + next + '(', start + 1);
 vm.runInNewContext(ts.transpileModule(source.slice(start, end) + '\\nexports.load = ' + load + ';', {
  compilerOptions:{module:ts.ModuleKind.CommonJS},
 }).outputText, h);
 const refresh = h.exports.load();
 expect(invoke).toHaveBeenCalledTimes(1);
 expect(h[setCards]).not.toHaveBeenCalled();
 restore(saved);
 await Promise.resolve();
 expect(h[setCards]).toHaveBeenCalledWith(saved);
 respond({data:{books:fresh}});
 await refresh;
 expect(h.prepareDiscovery).toHaveBeenCalledWith(kind, fresh, expect.objectContaining({savedCards:saved}));
 expect(h.readValidatedDiscovery).toHaveBeenCalledTimes(1);
 expect(h[setCards]).toHaveBeenLastCalledWith(fresh);
});
