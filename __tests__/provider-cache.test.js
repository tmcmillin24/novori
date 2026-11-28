const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ts = require('typescript');
const crypto = require('crypto').webcrypto;

function harness() {
  const rows = new Map(), locks = new Map(), discover = new Map(), identities = new Map(), legacy = [];
  const errors = { read: false, lock: false, write: false, usage: false };
  const catalogWrites = [], seriesDetails = new Map();
  const calls = [], env = { SUPABASE_URL: 'https://cache.test', SUPABASE_SERVICE_ROLE_KEY: 'server', HARDCOVER_API_TOKEN: 'hardcover', GOOGLE_BOOKS_API_KEY: 'google' };
  let upstream = async () => ({ data: { books: [] } });
  let claims = 0, hardcoverRequests = 0, catalog = [], isbnRequests = 0;
  const admin = {
    auth: { getUser: async token => token === 'reader' ? { data: { user: { id: 'reader' } } } : { error: 'invalid' } },
    rpc: async (name, args) => {
      if (name === 'novori_claim_api_cache_refresh') {
        if (errors.lock) return { error: { message: 'offline' } };
        const key = args.p_provider + ':' + args.p_request_key;
        const acquired = !(locks.get(key) > Date.now());
        if (acquired) locks.set(key, Date.now() + args.p_lease_seconds * 1000);
        return { data: [{ acquired, lock_until: new Date(locks.get(key)).toISOString() }] };
      }
      if ((name === 'novori_claim_isbndb_request' || name === 'novori_begin_isbndb_request')) { if (errors.usage) return {error:{message:'unavailable'}}; isbnRequests++; return {data:[{allowed:true}]}; }
      if ((name === 'novori_record_hardcover_request' || name === 'novori_begin_hardcover_request')) { if(errors.usage) return {error:{message:'tracking unavailable'}}; hardcoverRequests++; return {error:null}; }
      if (name === 'novori_claim_google_books_search') { claims++; return { data: [{ allowed: true, global_upstream_count: claims }] }; }
      if (name === 'novori_search_book_catalog_fuzzy') return { data: catalog };
      if (name === 'novori_search_verified_catalog_editions') {
        if (errors.read) return { error: { message: 'offline' } };
        const current = [...rows].filter(([key, row]) => (key.startsWith('hardcover_series:resolved-edition:v1:') || key.startsWith('isbndb:book:v2:')) &&
          Date.parse(row.stale_until) > Date.now()).map(([, row]) => row.response_json);
        const editions = legacy.filter(row => row.detail_complete && row.isbn_13 && ['google_books','isbndb'].includes(row.provider))
          .map(row => ({...row.metadata,id:row.provider_book_id}));
        return { data: [...current, ...editions].filter(book => args.p_titles.includes(book?.volumeInfo?.title?.replace(/\s+\([^()]+\)\s*$/, '').toLowerCase()))
          .map(metadata => ({ metadata })) };
      }
      return { data: null, error: null };
    },
    from(table) {
      const filters = {};
      const lowerBounds = {};
      const q = {
        update: () => q, select: () => q, eq: (k,v) => { filters[k] = v; return q; },
        in: (k,v) => { filters[k] = v; return q; }, gt: (k,v) => { lowerBounds[k] = v; return q; }, or: () => q, ilike: () => q, order: () => q, limit: () => q,
        maybeSingle: async () => {
          if (errors.read) return { error: { message: 'offline' } };
          return { data: table === 'book_api_cache' ? rows.get(filters.provider + ':' + filters.request_key) ?? null : table === 'novori_book_provider_ids' ? identities.get(filters.isbn13) ?? null : table === 'google_books_catalog' ? seriesDetails.get(filters.google_book_id) ?? catalog.find(row => row.google_book_id === filters.google_book_id) ?? null : null };
        },
        single: async () => ({data: identities.get(filters.isbn13) ?? null}),
        upsert: async data => {
          if (table === 'book_cover_candidates' || table === 'book_cover_selections') catalogWrites.push({ table, data });
          if (errors.write) return { error: { message: 'offline' } };
          if (table === 'novori_book_provider_ids') for (const row of Array.isArray(data) ? data : [data]) { if (!identities.has(row.isbn13)) identities.set(row.isbn13, {...row}); }
          if (table === 'google_books_catalog' && data.google_book_id?.startsWith('hardcover-series:'))
            seriesDetails.set(data.google_book_id,data);
          if (table === 'book_api_cache') for (const row of Array.isArray(data) ? data : [data]) rows.set(row.provider + ':' + row.request_key, { ...row });
          return { error: null };
        },
        then: resolve => Promise.resolve({ data: table === 'book_api_cache' ? [...rows.values()].filter(row =>
          Object.entries(filters).every(([key,value])=>Array.isArray(value)?value.includes(row[key]):value===row[key]) &&
          Object.entries(lowerBounds).every(([key,value])=>row[key]>value)) : table === 'novori_book_provider_ids' ? [...identities.values()].filter(row => !filters.isbn13 || filters.isbn13.includes(row.isbn13)) : table === 'book_editions' ? legacy.filter(row => (!filters.isbn_13 || (Array.isArray(filters.isbn_13) ? filters.isbn_13.includes(row.isbn_13) : row.isbn_13 === filters.isbn_13)) && (!filters.provider_book_id || row.provider_book_id === filters.provider_book_id)) : [], error: null }).then(resolve),
      };
      return q;
    },
  };
  const fetch = async (url, init) => {
    if (url.startsWith('https://cache.test/rest/')) {
      const u = new URL(url);
      if (init.method === 'POST') {
        const row = JSON.parse(init.body); discover.set(row.cache_key, row);
        return new Response('', { status: 200 });
      }
      const key = u.searchParams.get('cache_key').replace(/^eq\./, '');
      return new Response(JSON.stringify(discover.has(key) ? [discover.get(key)] : []));
    }
    calls.push({ url, init, body: init?.body ? JSON.parse(init.body) : null });
    const result = await upstream(url, init, calls.at(-1).body);
    return result instanceof Response ? result : new Response(JSON.stringify(result));
  };
  const modules = new Map();
  function load(relative) {
    const file = path.resolve(__dirname, '..', relative);
    if (modules.has(file)) return modules.get(file);
    const exports = {};
    modules.set(file, exports);
    const compiled = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    vm.runInNewContext(compiled, {
      exports, Response, Request, URL, URLSearchParams, TextEncoder, Uint8Array, AbortController, crypto, Date, Math, Error, Promise, setTimeout, clearTimeout,
      console: { info() {}, warn() {}, error() {} }, fetch,
      Deno: { env: { get: key => env[key] }, serve: handler => { exports.handler = handler; } },
      require: name => name.startsWith('https:') ? { createClient: () => admin }
        : name.includes('series-book-catalog') ? load(path.relative(path.resolve(__dirname, '..'), path.resolve(path.dirname(file), name)))
        : name.includes('book-catalog') ? { recordGoogleBooksInCatalog: async () => {} }
        : name.includes('book-cover-selector') ? { selectCanonicalGoogleCoversForWorkIds: async () => {} }
        : name.includes('discovery-canonical-covers') ? { applyCanonicalDiscoveryCovers: async payload => payload }
        : load(path.relative(path.resolve(__dirname, '..'), path.resolve(path.dirname(file), name))),
    });
    return exports;
  }
  const api = load('supabase/functions/_shared/provider-cache.ts');
  return { rows, locks, discover, identities, legacy, errors, calls, catalogWrites, env, admin, api, load,
    get isbnRequests() { return isbnRequests; },
    setCatalog: rows => { catalog = rows; },
    setUpstream: callback => { upstream = callback; }, get claims() { return claims; }, get hardcoverRequests() { return hardcoverRequests; },
    request: (endpoint, body, token = 'reader') => load(`supabase/functions/${endpoint}/index.ts`).handler(new Request('https://app.test', {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })).then(response => response.json()),
  };
}

const options = h => ({ admin: h.admin, provider: 'hardcover_series', key: 'series:test', freshMs: 10000, staleMs: 30000 });

test('warm, concurrent and negative cached values require only one load', async () => {
  const h = harness(); let count = 0;
  const load = async () => { count++; await new Promise(resolve => setTimeout(resolve, 20)); return null; };
  expect(await Promise.all(Array.from({ length: 4 }, () => h.api.cachedProviderValue({ ...options(h), load })))).toEqual([null, null, null, null]);
  expect(await h.api.cachedProviderValue({ ...options(h), load })).toBeNull();
  expect(count).toBe(1);
});

test('provider failure serves bounded stale data and suppresses repeat refreshes', async () => {
  const h = harness(); const row = { response_json: { books: ['old'] }, expires_at: new Date(Date.now()-1).toISOString(), stale_until: new Date(Date.now()+30000).toISOString() };
  h.rows.set('hardcover_series:series:test', row);
  let count=0; const load=async()=>{ count++; throw new Error('provider offline'); };
  expect(await h.api.cachedProviderValue({ ...options(h), load })).toEqual(row.response_json);
  expect(await h.api.cachedProviderValue({ ...options(h), load })).toEqual(row.response_json);
  expect(count).toBe(1);
  expect(h.rows.get('hardcover_series:series:test').stale_until).toBe(row.stale_until);
  row.stale_until = new Date(Date.now()-1).toISOString();
  await expect(h.api.cachedProviderValue({ ...options(h), load })).rejects.toThrow('cooling down');
  expect(count).toBe(1);
});

test('cache or lock outages fail closed without contacting a provider', async () => {
  for (const error of ['read','lock']) {
    const h=harness(); h.errors[error]=true; let count=0;
    await expect(h.api.cachedProviderValue({ ...options(h), load: async()=>{ count++; return {}; } })).rejects.toThrow();
    expect(count).toBe(0);
  }
});

test('GraphQL errors are not cached as successful empty results', async () => {
  const h=harness(); h.setUpstream(async()=>({ errors: [{ message: 'rate limited' }] }));
  const call=()=>h.api.cachedHardcoverFetch(h.admin,'https://api.hardcover.app/v1/graphql',{ body: JSON.stringify({ query:'query Test { books { id } }', variables:{} }) },10000,30000);
  await expect(call()).rejects.toThrow('GraphQL errors');
  await expect(call()).rejects.toThrow('cooling down');
  expect(h.calls.length).toBe(1);
});

test('Google fallback queries share results and reserve quota only for an actual request', async () => {
  const h=harness(); let quota=0;
  h.setUpstream(async()=>({ items:[{id:'a'}] }));
  const url='https://www.googleapis.com/books/v1/volumes?q=isbn%3A9781111111111&maxResults=5&printType=books&key=secret';
  const call=()=>h.api.cachedGoogleQuery(h.admin,url,async()=>{ quota++; return true; });
  expect(await (await call()).json()).toEqual({items:[{id:'a'}]});
  await call(); expect(quota).toBe(1); expect(h.calls.length).toBe(1);
  expect([...h.rows.keys()].some(key=>key.includes('secret'))).toBe(false);
});

test('Google resolver query reuses the existing search cache without a quota claim', async () => {
  const h=harness();
  h.rows.set('google_books:search:v1:shared title', { response_json:{items:[{id:'known'}]}, expires_at:new Date(Date.now()+10000).toISOString() });
  let quota=0;
  const response=await h.api.cachedGoogleQuery(h.admin,'https://www.googleapis.com/books/v1/volumes?q=Shared%20Title&maxResults=5&printType=books&key=secret',async()=>{quota++;return true;});
  expect((await response.json()).items[0].id).toBe('known');expect(h.calls.length).toBe(0);expect(quota).toBe(0);
});

function hcBook(isbn,id=1,title='Alpha') {
  return { id,title,rating:4.5,ratings_count:100,reviews_count:20,users_count:200,
    contributions:[{author:{name:'Author'}}], editions:[{isbn_13:isbn}] };
}
const book=(id,isbn,title='Alpha')=>({googleBookId:id,isbns:[isbn],title,authors:['Author']});

test('popularity reuses books across reordered, overlapping and new-edition batches', async () => {
  const h=harness();
  h.setUpstream(async(url,init,body)=>({data:{books:body.variables.isbns.map((isbn,i)=>hcBook(isbn,i+1,isbn==='9782222222222'?'Beta':'Alpha'))}}));
  const a=book('a','9781111111111'),b=book('b','9782222222222','Beta');
  expect((await h.request('hardcover-search-popularity',{books:[a,b]})).popularity.a.rating).toBe(4.5);
  await h.request('hardcover-search-popularity',{books:[b,a]});
  await h.request('hardcover-search-popularity',{books:[{...a,googleBookId:'new-edition',isbns:['9783333333333']}],allowTitleFallback:true});
  expect(h.calls.length).toBe(1);
});

test('forty popularity title misses use one batch request and cache confirmed no-matches', async()=>{
  const h=harness();h.setUpstream(async()=>({data:{}}));
  const books=Array.from({length:40},(_,i)=>({googleBookId:'id'+i,title:'Title '+i,authors:['Author'],isbns:[]}));
  expect((await h.request('hardcover-search-popularity',{books,allowTitleFallback:true})).popularity).toEqual({});
  expect(h.calls.length).toBe(1);expect(h.calls[0].body.query).toContain('book39: search');
  await h.request('hardcover-search-popularity',{books:books.slice(0,1),allowTitleFallback:true});
  expect(h.calls.length).toBe(1);
});

test('simultaneous overlapping popularity requests query each ISBN only once', async()=>{
  const h=harness();h.setUpstream(async(url,init,body)=>{
    await new Promise(resolve=>setTimeout(resolve,20));
    return {data:{books:body.variables.isbns.map(isbn=>hcBook(isbn,isbn==='9781111111111'?1:2,isbn==='9781111111111'?'Alpha':'Beta'))}};
  });
  const a=book('a','9781111111111'),b=book('b','9782222222222','Beta');
  const results=await Promise.all([h.request('hardcover-search-popularity',{books:[a,b]}),h.request('hardcover-search-popularity',{books:[a]})]);
  expect(results.every(result=>result.popularity?.a)).toBe(true);
  const isbns=h.calls.flatMap(call=>call.body.variables.isbns);
  expect(isbns.filter(isbn=>isbn===a.isbns[0]).length).toBe(1);
});

test('ISBN-only discovery popularity inputs produce matches',async()=>{
  const h=harness();h.setUpstream(async()=>({data:{books:[hcBook('9781111111111')]}}));
  expect((await h.request('hardcover-search-popularity',{books:[{googleBookId:'a',isbns:['9781111111111']}]})).popularity.a.hardcoverBookId).toBe(1);
});

test('series membership data is reused when a different book in the same series is opened',async()=>{
  const h=harness();
  const language={code2:'en'}, firstIsbn='9781111111111', secondIsbn='9782222222222';
  const record=(id,title,isbn)=>({id,title,contributions:[{author:{name:'A. Writer'}}],editions:[{isbn_13:isbn,language}],book_series:[{position:id,series:{id:50,name:'Series'}}]});
  const one=record(1,'One',firstIsbn), two=record(2,'Two',secondIsbn);
  h.setUpstream(async(url,init,body)=>body.query.includes('FindSeriesBooksByISBN')
    ? {data:{editions:[{isbn_13:firstIsbn,language,book:one}]}}
    : {data:{series_by_pk:{id:50,name:'Series',book_series:[{position:1,book:one},{position:2,book:two}]}}});
  const first=await h.request('hardcover-series',{isbn:firstIsbn});
  const second=await h.request('hardcover-series',{isbn:secondIsbn});
  expect(first.series).toMatchObject({id:50,currentPosition:1});
  expect(second.series).toMatchObject({id:50,currentPosition:2});
  expect(h.calls.map(call=>call.body.query.match(/query (\w+)/)[1])).toEqual(['FindSeriesBooksByISBN','GetSeries']);
});

test('a confirmed no-series result is cached and skips Google language lookup',async()=>{
  const h=harness();h.setUpstream(async()=>({data:{editions:[]}}));
  expect(await h.request('hardcover-series',{isbn:'9781111111111'})).toMatchObject({series:null,books:[]});
  await h.request('hardcover-series',{isbn:'9781111111111'});
  expect(h.calls.length).toBe(1);expect(h.claims).toBe(0);
});

test.each(['hardcover-trending','hardcover-recent-releases'])('fresh %s data survives pull-to-refresh with no provider request',async endpoint=>{
  const h=harness();const key=endpoint==='hardcover-trending'?'hardcover-trending:v8:90:100':'hardcover-recent-releases:v5:18:150';
  h.discover.set(key,{cache_key:key,payload:{books:[{id:1}]},refreshed_at:new Date(Date.now()-20*60000).toISOString()});
  expect((await h.request(endpoint,{forceRefresh:true})).books).toEqual([{id:1}]);
  expect(h.calls.length).toBe(0);
});

test.each(['hardcover-trending','hardcover-recent-releases'])('cold concurrent %s refreshes share the provider response',async endpoint=>{
  const h=harness();h.setUpstream(async()=>{await new Promise(resolve=>setTimeout(resolve,20));return {data:{books:[]}};});
  const results=await Promise.all([h.request(endpoint,{}),h.request(endpoint,{forceRefresh:true})]);
  expect(results.every(result=>Array.isArray(result.books))).toBe(true);
  expect(h.calls.length).toBe(1);
});

test('unsigned Hardcover requests and missing cache credentials never call the provider',async()=>{
  for(const endpoint of ['hardcover-search-popularity','hardcover-series','hardcover-trending','hardcover-recent-releases']){
    const h=harness();expect((await h.request(endpoint,{books:[book('a','9781111111111')],isbn:'9781111111111'},'invalid')).error).toBeTruthy();
    delete h.env.SUPABASE_SERVICE_ROLE_KEY;
    expect((await h.request(endpoint,{books:[book('a','9781111111111')],isbn:'9781111111111'})).error).toBeTruthy();
    expect(h.calls.length).toBe(0);
  }
});

test('derived cache entries do not extend the freshness of their upstream source',async()=>{
  const h=harness();const deadline=Date.now()+5000;
  await h.api.cachedProviderValue({...options(h),sourceExpiresAt:()=>deadline,load:async()=>({books:[1]})});
  expect(Date.parse(h.rows.get('hardcover_series:series:test').expires_at)).toBe(deadline);
});

test('Hardcover 429 backoff suppresses different uncached query keys too',async()=>{
  const h=harness();h.setUpstream(async()=>new Response('{}',{status:429}));
  const call=query=>h.api.cachedHardcoverFetch(h.admin,'https://api.hardcover.app/v1/graphql',{body:JSON.stringify({query,variables:{}})},10000,30000);
  await expect(call('query First { books { id } }')).rejects.toThrow('429');
  await expect(call('query Second { series { id } }')).rejects.toThrow('cooling down');
  expect(h.calls.length).toBe(1);
});

test.each(['google-books-detail','google-books-search'])('%s preserves stale data on network failure and caches the retry cooldown',async endpoint=>{
  const h=harness();const key=endpoint==='google-books-detail'?'detail:v1:known':'search:v1:known';
  const payload=endpoint==='google-books-detail'?{id:'known',volumeInfo:{title:'Known'}}:{items:[{id:'known'}]};
  h.rows.set('google_books:'+key,{response_json:payload,expires_at:new Date(Date.now()-1).toISOString(),stale_until:new Date(Date.now()+100000).toISOString()});
  h.setUpstream(async()=>{throw new Error('offline');});
  const body=endpoint==='google-books-detail'?{volumeId:'known'}:{query:'known'};
  expect((await h.request(endpoint,body)).data).toEqual(payload);
  expect((await h.request(endpoint,body)).cache.googleRequestMade).toBe(false);
  expect(h.calls.length).toBe(1);expect(h.claims).toBe(1);
});

test('Google 404 results are negatively cached without consuming quota repeatedly',async()=>{
  const h=harness();h.setUpstream(async()=>new Response('{}',{status:404}));
  expect((await h.request('google-books-detail',{volumeId:'missing'})).status).toBe(404);
  expect((await h.request('google-books-detail',{volumeId:'missing'})).status).toBe(404);
  expect(h.calls.length).toBe(1);expect(h.claims).toBe(1);
});

test('Google query failures cannot become year-long no-match identity cache entries',async()=>{
  const h=harness();h.setUpstream(async()=>new Response('{}',{status:503}));
  const result=await h.request('google-books-resolve',{mode:'identity',title:'Unknown',author:'Author'});
  expect(result.ok).toBe(false);
  expect([...h.rows.keys()].some(key=>key.startsWith('google_books:identity:'))).toBe(false);
});

test('Google resolver and normal search share the same query cache',async()=>{
  const h=harness();h.setUpstream(async()=>({items:[]}));
  expect((await h.request('google-books-resolve',{mode:'identity',title:'Unseen Title',author:'Author'})).ok).toBe(true);
  expect((await h.request('google-books-search',{query:'Unseen Title'})).ok).toBe(true);
  expect(h.calls.length).toBe(1);expect(h.claims).toBe(1);
});

test('Google pagination uses a separate shared cache key and actual upstream offset',async()=>{
  const h=harness();h.setUpstream(async()=>({items:[]}));
  await h.request('google-books-search',{query:'New',startIndex:40});
  await h.request('google-books-search',{query:'New',startIndex:40});
  expect(h.calls.length).toBe(1);expect(new URL(h.calls[0].url).searchParams.get('startIndex')).toBe('40');
});

test('successful no-match Google mappings get six hours, and legacy year-long negatives are capped',async()=>{
  const h=harness();h.setUpstream(async()=>({items:[]}));
  await h.request('google-books-resolve',{mode:'identity',title:'Unknown',author:'Author'});
  const row=[...h.rows.entries()].find(([key])=>key.startsWith('google_books:identity:'))[1];
  expect(Date.parse(row.expires_at)-Date.parse(row.fetched_at)).toBeLessThan(7*3600000);
  row.fetched_at=new Date(Date.now()-8*86400000).toISOString();
  row.expires_at=new Date(Date.now()+365*86400000).toISOString();row.stale_until=new Date(Date.now()+730*86400000).toISOString();
  h.locks.clear();
  h.rows.delete('google_books:search:v1:unknown');
  await h.request('google-books-resolve',{mode:'identity',title:'Unknown',author:'Author'});
  expect(h.calls.length).toBe(2);
});

 test('Hardcover counts actual upstream attempts once, never warm cache reads',async()=>{
 const h=harness();const init={method:'POST',body:JSON.stringify({query:'query { books { id } }'})};
 await h.api.cachedHardcoverFetch(h.admin,'https://api.hardcover.app/v1/graphql',init,10000,30000);
 await h.api.cachedHardcoverFetch(h.admin,'https://api.hardcover.app/v1/graphql',init,10000,30000);
 expect(h.hardcoverRequests).toBe(1);expect(h.calls).toHaveLength(1);
 });
 test('Hardcover tracking failures cannot silently send uncounted requests',async()=>{
 const h=harness();h.errors.usage=true;
 await expect(h.api.fetchHardcoverUpstream(h.admin,'https://api.hardcover.app/v1/graphql',{})).rejects.toThrow('Could not record');
 expect(h.calls).toHaveLength(0);expect(h.hardcoverRequests).toBe(0);
 });
 test('failed Hardcover attempts count, rate-limit cooldown retries do not',async()=>{
 const h=harness();h.setUpstream(async()=>new Response('{}',{status:429}));
 await h.api.fetchHardcoverUpstream(h.admin,'https://api.hardcover.app/v1/graphql',{});
 await expect(h.api.fetchHardcoverUpstream(h.admin,'https://api.hardcover.app/v1/graphql',{})).rejects.toThrow('cooling down');
 expect(h.hardcoverRequests).toBe(1);expect(h.calls).toHaveLength(1);
 });

const catalogCandidate=(id,author)=>({metadata:{id,volumeInfo:{title:'The Perfect Son',authors:[author],language:'en'}},similarity_score:0.9,title_similarity:0.9,author_similarity:0.1});
test('a title-only catalog match cannot answer a title plus different author query',async()=>{
 const h=harness();h.setCatalog([catalogCandidate('wrong','Other Author')]);
 h.setUpstream(async()=>({items:[catalogCandidate('correct','Freida McFadden').metadata]}));
 const result=await h.request('google-books-search',{query:'the perfect son freida'});
 expect(result.data.items.map(b=>b.id)).toEqual(['correct']);expect(result.cache.googleRequestMade).toBe(true);expect(h.claims).toBe(1);
 await h.request('google-books-search',{query:'the perfect son freida'});expect(h.claims).toBe(1);
});
test('a full cached query wins over an incomplete title catalog',async()=>{
 const h=harness();h.setCatalog([catalogCandidate('wrong','Other Author')]);
 h.rows.set('google_books:search:v1:the perfect son',{response_json:{items:[catalogCandidate('correct','Freida McFadden').metadata,catalogCandidate('wrong','Other Author').metadata]},expires_at:new Date(Date.now()+10000).toISOString(),stale_until:new Date(Date.now()+30000).toISOString()});
 const result=await h.request('google-books-search',{query:'the perfect son'});
 expect(result.data.items.map(b=>b.id)).toContain('correct');expect(h.calls).toHaveLength(0);
});
test('a catalog result matching title and author retains its zero-request fast path',async()=>{
 const h=harness();h.setCatalog([catalogCandidate('correct','Freida McFadden'),catalogCandidate('wrong','Other Author')]);
 const result=await h.request('google-books-search',{query:'the perfect son freida'});
 expect(result.data.items.map(b=>b.id)).toEqual(['correct']);expect(h.calls).toHaveLength(0);expect(h.claims).toBe(0);
});

test('small title typos still use valid catalog matches without a provider request',async()=>{
 const h=harness();h.setCatalog([catalogCandidate('correct','Freida McFadden')]);
 const result=await h.request('google-books-search',{query:'the perfct son'});
 expect(result.data.items.map(b=>b.id)).toEqual(['correct']);expect(h.calls).toHaveLength(0);
});

test('scoped title/author fallback queries share the normal Google cache and quota guards',async()=>{
 const h=harness();h.setUpstream(async url=>{
 expect(new URL(url).searchParams.get('q')).toBe('intitle:"the perfect son" inauthor:"freida"');
 return {items:[catalogCandidate('correct','Freida McFadden').metadata]};
 });
 const query='intitle:"the perfect son" inauthor:"freida"';
 expect((await h.request('google-books-search',{query})).data.items[0].id).toBe('correct');
 expect((await h.request('google-books-search',{query})).cache.googleRequestMade).toBe(false);
 expect(h.claims).toBe(1);expect(h.calls).toHaveLength(1);
});

test('nearby author initials cannot borrow the established author popularity, and both outcomes are cached',async()=>{
 const h=harness();const hits={hits:[{document:{id:123,title:'Hunting Adeline',author_names:['H. D. Carlton'],users_count:12000,ratings_count:9000,rating:4.3}}]};
 h.setUpstream(async(_url,_init,body)=>body.query.includes('HardcoverSearchStats')?{data:{books:[{id:123,title:'Hunting Adeline',users_count:12000,ratings_count:9000,reviews_count:100,rating:4.3,contributions:[{author:{name:'H. D. Carlton'}}]}]}}:{data:{book0:{results:hits},book1:{results:hits}}});
 const books=[{googleBookId:'lookalike',title:'Hunting Adeline',authors:['H.E. Carlton'],isbns:[]},{googleBookId:'original',title:'Hunting Adeline',authors:['H. D. Carlton'],isbns:[]}];
 const result=await h.request('hardcover-search-popularity',{books,allowTitleFallback:true});
 expect(result.popularity.original.usersCount).toBe(12000);expect(result.popularity.lookalike).toBeUndefined();
 await h.request('hardcover-search-popularity',{books,allowTitleFallback:true});expect(h.calls).toHaveLength(2);expect(h.hardcoverRequests).toBe(2);
});


const isbnBook = (overrides = {}) => ({ isbn13: '9780134093413', title: 'Campbell Biology', authors: ['Jane B. Reece'], pages: 1488, language: 'eng', image: 'https://images.isbndb.com/covers/9780134093413.jpg', image_original: 'https://temporary.test/expire?secret=unsafe', ...overrides });
function isbnHarness() {
  const h = harness(); h.env.NOVORI_BOOK_PROVIDER = 'isbndb'; h.env.ISBNDB_API_KEY = 'private-isbn-key';
  h.setUpstream(async url => url.includes('/book/') ? {book: isbnBook()} : {books:[isbnBook()],total:1});
  return h;
}

test.each([
  ['Curse the Heart', 'Mystics of Ashora', 'Emily Blackwood', '9798195073749'],
  ['Winter Charts', 'The Mapmakers', 'Lena Grant', '9780134093413'],
])('Discover finds the durable verified edition of %s even with empty provider searches', async (title, series, author, isbn) => {
  const h = isbnHarness();
  const id = `nv_${isbn}`;
  const publishedTitle = `${title} (${series})`;
  const edition = { id, source:{provider:'isbndb',isbn13:isbn}, volumeInfo:{title:publishedTitle,authors:[author],language:'en'} };
  h.legacy.push({provider:'isbndb',provider_book_id:id,isbn_13:isbn,detail_complete:true,metadata:edition});
  h.setCatalog([{google_book_id:id, fetched_at:new Date().toISOString(), metadata:edition}]);
  h.setUpstream(async () => ({books:[],total:0}));
  for (const query of [title, `${title} ${author}`, publishedTitle]) {
    const search = () => h.request('google-books-search', {query});
    const before = h.isbnRequests;
    const result = await search();
    expect(result.data.items.map(book => book.id)).toEqual([id]);
    expect((await h.request('google-books-detail', {volumeId:id})).data.id).toBe(id);
    expect((await search()).data).toEqual(result.data);
    expect(h.isbnRequests - before).toBe(1);
  }
  expect((await h.request('google-books-search', {query:`${title} by Other Writer`})).data.items).toEqual([]);
  expect(h.hardcoverRequests).toBe(0);
});
test('ISBNdb search uses header authentication, a separate shared cache and preserves legacy identity', async () => {
  const h = isbnHarness();
  h.legacy.push({ provider_book_id: 'existing-volume', isbn_13: '9780134093413', metadata: { id:'existing-volume',volumeInfo:{title:'Campbell Biology',authors:['Jane B. Reece']}}});
  const first = await h.request('google-books-search',{query:'Campbell Biology'});
  expect(first).toMatchObject({ok:true,provider:'isbndb',data:{items:[{id:'existing-volume',source:{provider:'isbndb'}}]}});
  await h.request('google-books-search',{query:'campbell biology'});
  expect(h.calls).toHaveLength(1); expect(h.isbnRequests).toBe(1); expect(h.claims).toBe(0);
  expect(h.calls[0].init.headers.Authorization).toBe('private-isbn-key');
  expect(JSON.stringify(first)).not.toContain('image_original'); expect(JSON.stringify(first)).not.toContain('temporary.test');
  expect([...h.rows.keys()]).toContain('isbndb:search:v2:campbell biology:1');
});
test('ISBNdb concurrent search misses coalesce without contacting Google', async () => {
  const h = isbnHarness();
  h.setUpstream(async()=>{await new Promise(resolve=>setTimeout(resolve,25));return {books:[isbnBook()],total:1};});
  const results = await Promise.all(Array.from({length:4},()=>h.request('google-books-search',{query:'Campbell Biology'})));
  expect(results.every(r=>r.ok)).toBe(true); expect(h.calls).toHaveLength(1);
  expect(h.calls[0].url).toContain('api2.isbndb.com');
});
test('a missing title uses the scoped ISBNdb cache shared with the series resolver', async () => {
  const h = isbnHarness();
  const title = 'Curse the Heart';
  const isbn = '9798195073749';
  const authors = ['Emily Blackwood'];
  h.setUpstream(async url => new URL(url).searchParams.get('column') === 'title' ? {
    books: [isbnBook({ isbn13: isbn, title, authors })], total: 1,
  } : { books: [isbnBook({ title: 'An Unrelated Book' })], total: 1 });
  const search = query => h.request('google-books-search', { query });

  const first = await search(title);
  expect(first.data.items).toContainEqual(expect.objectContaining({id: `nv_${isbn}`, volumeInfo: expect.objectContaining({ title, authors })}));
  expect(h.isbnRequests).toBe(2);
  expect((await search(title.toLowerCase())).data).toEqual(first.data);
  const scoped = await h.load('supabase/functions/_shared/isbndb.ts').isbnDbSearch(h.admin, 'reader', title, 0,
    { resolvePreferredCover: false, titleOnly: true });
  expect(scoped.items[0].id).toBe(`nv_${isbn}`);
  expect(h.isbnRequests).toBe(2);
  expect(h.hardcoverRequests).toBe(0);
});

test.each([
  'curse the heart Emily Blackwood',
  'curse the heart by Emily Blackwood',
  'intitle:"Curse the Heart" inauthor:"Emily Blackwood"',
])('a cold title and author search scopes ISBNdb to the title for %s', async query => {
  const h = isbnHarness();
  const isbn = '9781958968123';
  const print = isbnBook({ isbn13: isbn, title: 'Curse the Heart: Mystics of Ashora Book 2', authors: ['Emily Blackwood'] });
  const sameTitle = isbnBook({ title: 'Curse the Heart', authors: ['Another Writer'] });
  h.setUpstream(async rawUrl => {
    const url = new URL(rawUrl);
    if (url.searchParams.get('column') === 'title' && decodeURIComponent(url.pathname).toLowerCase() === '/books/curse the heart') {
      return { books: [sameTitle, print], total: 2 };
    }
    return { books: [], total: 0 };
  });
  const search = () => h.request('google-books-search', { query });
  expect((await search()).data.items).toMatchObject([{ id: `nv_${isbn}`, volumeInfo: { title: 'Curse the Heart', authors: ['Emily Blackwood'] } }]);
  expect(h.isbnRequests).toBe(2);
  await search();
  expect(h.isbnRequests).toBe(2);
  expect(h.hardcoverRequests).toBe(0);
});

test('a combined search can reuse a title response already cached by the series resolver', async () => {
  const h = isbnHarness();
  const isbn = '9781958968123';
  const title = 'Curse the Heart';
  const query = `${title} Blackwood`;
  h.setUpstream(async () => ({ books: [isbnBook({ isbn13: isbn, title, authors: ['Emily Blackwood'] })], total: 1 }));
  await h.load('supabase/functions/_shared/isbndb.ts').isbnDbSearch(h.admin, 'reader', title, 0, { titleOnly: true });
  await h.api.writeProviderCache(h.admin, 'isbndb', `search:v2:${query.toLowerCase()}:1`, { items: [], totalItems: 0 }, 86400000, 7 * 86400000);
  expect((await h.request('google-books-search', { query })).data.items[0].id).toBe(`nv_${isbn}`);
  expect(h.isbnRequests).toBe(1);
});

test('a literal title can still match even when its last two words look like an author', async () => {
  const h = isbnHarness();
  const title = 'I Who Have Never Known Men';
  h.setUpstream(async rawUrl => {
    const url = new URL(rawUrl);
    return url.searchParams.get('column') === 'title' && decodeURIComponent(url.pathname) === `/books/${title}`
      ? { books: [isbnBook({ title, authors: ['Jacqueline Harpman'] })], total: 1 }
      : { books: [], total: 0 };
  });
  const search = () => h.request('google-books-search', { query: title });
  expect((await search()).data.items[0].volumeInfo.title).toBe(title);
  expect(h.isbnRequests).toBe(3);
  await search();
  expect(h.isbnRequests).toBe(3);
});

test.each(['Harry Potter', 'J K Rowling', 'inauthor:"J K Rowling"'])('promising first-page results skip the ISBNdb fallback for %s', async query => {
  const h = isbnHarness();
  h.setUpstream(async () => ({ books: [isbnBook({ title: 'Harry Potter and the Goblet of Fire', authors: ['J. K. Rowling'] })] }));
  const result = await h.request('google-books-search', { query });
  expect(result.data.items).toHaveLength(1);
  expect(h.isbnRequests).toBe(1);
});

test('search recovers a verified edition even when the ranked query is already cached empty', async () => {
  const h = isbnHarness();
  const isbn = '9798195073749';
  const title = 'Curse the Heart';
  const book = { id: `nv_${isbn}`, source: { provider: 'hardcover', isbn13: isbn },
    volumeInfo: { title, authors: ['Emily Blackwood'], language: 'en' } };
  const queries = [title, `${title} Emily Blackwood`, `${title} by Emily Blackwood`, 'intitle:"Curse the Heart" inauthor:"Emily Blackwood"'];
  h.setUpstream(async () => ({ books: [], total: 0 }));
  for (const query of queries) expect((await h.request('google-books-search', { query })).data.items).toEqual([]);
  const calls = h.calls.length;
  await h.api.writeProviderCache(h.admin, 'hardcover_series', 'resolved-edition:v1:23:31', book, 86400000, 7 * 86400000);
  for (const query of queries) expect((await h.request('google-books-search', { query })).data.items).toEqual([book]);
  expect(h.calls).toHaveLength(calls);
  expect((await h.request('google-books-search', { query: `${title} by Other Writer` })).data.items).toEqual([]);
});

test('an audiobook does not suppress recovery, and the title fallback adds only reading editions', async () => {
  const h = isbnHarness();
  const title = 'Curse the Heart';
  const authors = ['Emily Blackwood'];
  const foreign = isbnBook({ title, authors, language:'spa' });
  const audio = isbnBook({ isbn13: '9781601422088', title, authors, binding: 'audiobook' });
  const reading = isbnBook({ isbn13: '9798195073749', title, authors });
  h.setUpstream(async url => new URL(url).searchParams.get('column') === 'title' ?
    {books: [reading, audio, foreign], total: 3} : {books: [audio], total: 1});
  const result = await h.request('google-books-search', { query: title });
  expect(result.data.items.map(book => book.id)).toEqual([`nv_${audio.isbn13}`, `nv_${reading.isbn13}`]);
  expect(h.isbnRequests).toBe(2);
});
test('ISBNdb mode blocks accidental direct Google Books requests at the network boundary', async () => {
 const h = isbnHarness();
 await expect(h.api.fetchJsonWithTimeout('https://www.googleapis.com/books/v1/volumes?q=accidental')).rejects.toThrow('disabled while ISBNdb');
 expect(h.calls).toHaveLength(0);
});
test('ISBNdb series fallback uses the ISBNdb shared search cache and never Google quota', async () => {
 const h = isbnHarness();
 const read = () => h.api.cachedGoogleQuery(h.admin, 'https://www.googleapis.com/books/v1/volumes?q=Campbell%20Biology&maxResults=10', async () => { throw new Error('Google quota must not be called'); });
 expect((await (await read()).json()).items[0].source.provider).toBe('isbndb');
 await read();
 expect(h.isbnRequests).toBe(1);
 expect(h.calls.every(call => call.url.startsWith('https://api2.isbndb.com/'))).toBe(true);
 expect(h.claims).toBe(0);
});
test.each(['hardcover-series', 'hardcover-search-popularity', 'hardcover-trending', 'hardcover-recent-releases'])('%s has no raw Hardcover fetch outside the tracked boundary', endpoint => {
 const source = fs.readFileSync(path.join(__dirname, '../supabase/functions', endpoint, 'index.ts'), 'utf8');
 expect(source).not.toMatch(/\bfetch\s*\(\s*['"`]https:\/\/api\.hardcover\.app/);
 expect(source).toMatch(/cachedHardcoverFetch|fetchHardcoverUpstream/);
});
test('ISBNdb barcode lookup, new-ID details, and preserved-ID details share the same ISBN cache', async () => {
  const h = isbnHarness();
  const scan = await h.request('google-books-resolve',{mode:'isbn',isbn:'9780134093413'});
  expect(scan.data.book.id).toBe('nv_9780134093413');
  expect((await h.request('google-books-detail',{volumeId:scan.data.book.id})).data.volumeInfo.pageCount).toBe(1488);
  h.legacy.push({provider_book_id:'legacy',isbn_13:'9780134093413'});
  expect((await h.request('google-books-detail',{volumeId:'legacy'})).data.id).toBe('legacy');
  expect(h.calls).toHaveLength(1);
});
test('ISBNdb identities reject an ISBN pointing to the wrong author and do not accept the wrong search result', async () => {
  const h = isbnHarness(); h.setUpstream(async url => url.includes('/book/') ? {book:isbnBook({title:'Hunting Adeline',authors:['H. E. Carlton']})} : {books:[isbnBook({title:'Hunting Adeline',authors:['H. E. Carlton']})],total:1});
  const result = await h.request('google-books-resolve',{mode:'identity',title:'Hunting Adeline',author:'H. D. Carlton',isbn:'9780134093413'});
  expect(result.data.googleBookId).toBeNull();
});
test('ISBNdb requires a valid reader and fails closed when quota controls fail', async () => {
  const h = isbnHarness(); expect((await h.request('google-books-search',{query:'Campbell'},'bad')).status).toBe(401);
  expect(h.calls).toHaveLength(0);
  h.errors.usage = true; expect((await h.request('google-books-search',{query:'Campbell'})).ok).toBe(false);
  expect(h.calls).toHaveLength(0);
});
test('ISBNdb adapter validates checksums, handles ISBN10, and never persists temporary or insecure images', () => {
  const api = isbnHarness().load('supabase/functions/_shared/isbndb.ts');
  expect(api.validIsbn13('9780134093414')).toBeNull();
  expect(api.isbn13From10('0134093410')).toBe('9780134093413');
  expect(api.adaptIsbnDbBook(isbnBook({image:'http://images.isbndb.com/cover.jpg'})).volumeInfo.imageLinks.thumbnail).toBe('https://images.isbndb.com/cover.jpg');
  expect(api.adaptIsbnDbBook(isbnBook({image:'https://images.isbndb.com/placeholder.jpg'})).volumeInfo.imageLinks).toBeUndefined();
  expect(api.identityMatches(api.adaptIsbnDbBook(isbnBook({title:'The Perfect Son',authors:['Freida McFadden']})),'The Perfect Son','Freida')).toBe(true);
});
test('series fallback uses ISBNdb under the provider switch and never claims Google quota', async () => {
  const h = isbnHarness(); let google = 0;
  const r = await h.api.cachedGoogleQuery(h.admin,'https://www.googleapis.com/books/v1/volumes?q=isbn:9780134093413&key=old',async()=>{google++;return true;});
  expect((await r.json()).items[0].source.provider).toBe('isbndb'); expect(google).toBe(0);expect(h.calls).toHaveLength(1);
});

test('ISBNdb detail links survive rollback of the search provider', async () => {
 const h=isbnHarness();
 await h.request('google-books-resolve',{mode:'isbn',isbn:'9780134093413'});
 h.env.NOVORI_BOOK_PROVIDER='google_books';
 const r=await h.request('google-books-detail',{volumeId:'nv_9780134093413'});
 expect(r).toMatchObject({ok:true,provider:'isbndb',data:{id:'nv_9780134093413'}});
 expect(h.calls).toHaveLength(1);
});

test('ISBNdb retains binding, normalizes personal author names, and preserves short print page counts',()=>{
 const api=isbnHarness().load('supabase/functions/_shared/isbndb.ts');
 const audio=api.adaptIsbnDbBook(isbnBook({binding:'MP3 CD',pages:1,authors:['McFadden, Freida']}));
 expect(audio.novoriEdition).toMatchObject({binding:'MP3 CD',format:'audio'});expect(audio.volumeInfo.pageCount).toBeUndefined();expect(audio.volumeInfo.authors).toEqual(['Freida McFadden']);
 const print=api.adaptIsbnDbBook(isbnBook({binding:'Paperback',pages:1}));
 expect(print.volumeInfo.pageCount).toBe(1);expect(print.novoriEdition.format).toBe('print');
});

test('old work popularity contaminated by a mislabeled set is rebuilt once and then reused',async()=>{
 const h=harness();
 const oldKey='hardcover_popularity:work:v1:'+await h.api.cacheDigest({title:'alpha',authors:['author']});
 h.rows.set(oldKey,{response_json:{kind:'book_popularity',value:{rating:4,ratingsCount:16,usersCount:20,hardcoverBookId:99}},expires_at:new Date(Date.now()+86400000).toISOString()});
 h.setUpstream(async()=>({data:{books:[hcBook('9781111111111')]}}));
 const request={books:[book('a','9781111111111')],allowTitleFallback:true};
 expect((await h.request('hardcover-search-popularity',request)).popularity.a.ratingsCount).toBe(100);
 await h.request('hardcover-search-popularity',request);
 expect(h.calls).toHaveLength(1);
});

test('warm ISBNdb search classifies old short-title sets without a provider request',async()=>{
 const h=harness();h.env.NOVORI_BOOK_PROVIDER='isbndb';
 const set={id:'nv_9781635577716',source:{provider:'isbndb',isbn13:'9781635577716'},volumeInfo:{title:'A court of thorns and roses',authors:['Sarah J. Maas'],pageCount:3300,description:'All five of the Court of Thorns and Roses hardcovers with the new series look in a luxe box set.'}};
 h.rows.set('isbndb:search:v2:a court of thorns and roses:1',{response_json:{items:[set],totalItems:1},expires_at:new Date(Date.now()+86400000).toISOString()});
 const response=await h.request('google-books-search',{query:'a court of thorns and roses'});
 expect(response.data.items[0].volumeInfo.title).toMatch(/Box Set/);
 expect(h.calls).toHaveLength(0);
 const api=h.load('supabase/functions/_shared/isbndb.ts');
 expect(api.identityMatches(set,'A Court of Thorns and Roses','Sarah J. Maas')).toBe(false);
 expect(api.identityMatches(response.data.items[0],'A Court of Thorns and Roses Box Set','Sarah J. Maas')).toBe(true);
});

test('series lookup tries a second verified duplicate and rejects another author before requesting full metadata', async () => {
 const h = harness();
 h.env.NOVORI_BOOK_PROVIDER = 'isbndb';
 const language = { code2: 'en' };
 const make = (id, series) => ({ id, title: 'Catching Fire', contributions: [{ author: { name: 'Suzanne Collins' } }],
  editions: [{ id: 100 + id, title: 'Catching Fire', isbn_13: '9780439023498', language,
   image: { url: 'https://art/catching-fire.jpg' }, reading_format: { format: 'Physical Book' } }],
  book_series: series ? [{ position: 2, series: { id: 50, name: 'The Hunger Games' } }] : [] });
 h.setUpstream(async (_url, _init, body) => {
  if (body.query.includes('FindSeriesBooksByISBN')) return { data: { editions: [] } };
  if (body.query.includes('SeriesBooksById')) return { data: { books: body.variables.ids.map(id=>make(id,id===2)) } };
  if (body.query.includes('GetSeries')) return { data: { series_by_pk: { id: 50, name: 'The Hunger Games', book_series: [{ position: 2, book: make(2, true) }] } } };
  return { data: { search: { results: { hits: [
   { document: { id: 3, title: 'Catching Fire', author_names: ['Other Author'] } },
   { document: { id: 1, title: 'Catching Fire', author_names: ['Suzanne Collins'] } },
   { document: { id: 2, title: 'Catching Fire', author_names: ['Suzanne Collins'] } },
  ] } } } };
 });
 const body = { title: 'Catching Fire', authors: ['Suzanne Collins'], isbn: '9780439023498' };
 const result = await h.request('hardcover-series', body);
 expect(result.series).toMatchObject({ id: 50, currentPosition: 2 });
 expect(h.catalogWrites).toEqual([]);
 expect(result.books[0]).toMatchObject({ title: 'Catching Fire', coverEdition: { language: 'en', url: 'https://art/catching-fire.jpg' } });
 expect(h.calls.filter(call => call.body.query.includes('SeriesBooksById')).map(call => call.body.variables.ids)).toEqual([[1, 2]]);
 const count = h.calls.length;
 await h.request('hardcover-series', body);
 await h.request('hardcover-series', { ...body, isbn: '9780545586177', isbns: ['9780545586177'] });
 expect(h.calls.length).toBe(count);
 expect(h.claims).toBe(0);
});

test.each(['hardcover-trending', 'hardcover-recent-releases'])('%s retains Hardcover work artwork and verified text ISBNs before a listing has a Novori ID', async endpoint => {
 const h = harness();
 const book = { id: 2, title: 'Catching Fire', image: { url: 'https://art/en-llamas.jpg' },
  contributions: [{ contribution: 'Author', author: { name: 'Suzanne Collins' } }],
  editions: [
   { id: 1, title: 'En Llamas', isbn_13: '9781111111111', language: { code2: 'es' }, image: { url: 'https://art/en-llamas.jpg' } },
   { id: 2, title: 'Catching Fire', isbn_13: '9780439023498', language: { code2: 'en' }, image: { url: 'https://art/catching-fire.jpg' }, reading_format: { format: 'Physical Book' } },
  ] };
 h.setUpstream(async (_url, _init, body) => body.query.includes('GetTrendingBooks') ? { data: { page0: { ids: [2] } } } : { data: { books: [book] } });
 const result = await h.request(endpoint, {});
 expect(result.books[0]).toMatchObject({ title: 'Catching Fire', coverUrl: 'https://art/en-llamas.jpg', coverProof: {version:2,hardcoverBookId:2,url:'https://art/en-llamas.jpg'}, isbns: ['9780439023498'] });
 const count = h.calls.length;
 await h.request(endpoint, { forceRefresh: true });
 expect(h.calls.length).toBe(count);
});

test('popularity chooses library adds ahead of ratings and refuses title-prefix adaptations',async()=>{
 const h=harness();
 const original={...hcBook('9781111111111',1,'Fourth Wing'),users_count:50000,ratings_count:100};
 const reviewed={...hcBook('9781111111111',2,'Fourth Wing'),users_count:100,ratings_count:99999};
 const adaptation={...hcBook('9781111111111',3,'Fourth Wing, the Graphic Novel: Volume One'),users_count:999999,ratings_count:999999};
 h.setUpstream(async()=>({data:{books:[adaptation,reviewed,original]}}));
 const result=await h.request('hardcover-search-popularity',{books:[book('novel','9781111111111','Fourth Wing')]});
 expect(result.popularity.novel.usersCount).toBe(50000);
 expect(result.popularity.novel.hardcoverBookId).toBe(1);
});
test('graphic adaptation cannot borrow the original novel library count on a title fallback',async()=>{
 const h=harness();
 h.setUpstream(async(_url,_init,body)=>body.query.includes('search(')?{data:{book0:{results:{hits:[{document:{id:1,title:'Fourth Wing',author_names:['Author'],users_count:50000,ratings_count:100}}]}}}}:{data:{books:[]}});
 const result=await h.request('hardcover-search-popularity',{books:[book('graphic','9781111111111','Fourth Wing, the Graphic Novel: Volume One')],allowTitleFallback:true});
 expect(result.popularity.graphic).toBeUndefined();
 expect(h.calls.at(-1).body.query).toContain('_text_match:desc,users_count:desc');
});

test('equal library adds prefer review count ahead of rating count',async()=>{
 const h=harness();
 h.setUpstream(async()=>({data:{books:[{...hcBook('9781111111111',1),users_count:100,reviews_count:10,ratings_count:99999},{...hcBook('9781111111111',2),users_count:100,reviews_count:50,ratings_count:100}]}}));
 const result=await h.request('hardcover-search-popularity',{books:[book('novel','9781111111111')]});
 expect(result.popularity.novel.hardcoverBookId).toBe(2);
});
test.each(['hardcover-trending','hardcover-recent-releases'])('%s excludes audiobook originals and retains verified primary Hardcover art',async endpoint=>{
 const h=harness();
 const text={id:20,title:'A Novel',isbn_13:'9781111111111',language:{code2:'en'},reading_format:{format:'Physical Book'},image:{url:'https://assets.hardcover.app/primary.jpg'},release_date:'2023-01-01'};
 const novel={id:2,title:'A Novel',users_count:100,reviews_count:50,default_cover_edition:text,contributions:[{contribution:'Author',author:{name:'Writer'}}],editions:[{...text,id:21,image:{url:'https://art/old.jpg'},release_date:'1998-01-01'},text],cached_tags:{Genre:['Fantasy','Fängelser']}};
 const audio={...novel,id:3,title:'The Infinite Extent',default_cover_edition:null,editions:[{...text,title:'The Infinite Extent',reading_format:{format:'Audiobook'},audio_seconds:1234}]};
 h.setUpstream(async(_url,_init,body)=>body.query.includes('GetTrendingBooks')?{data:{page0:{ids:[2,3]}}}:{data:{books:[novel,audio]}});
 const result=await h.request(endpoint,{});
 expect(result.books).toHaveLength(1);
 expect(result.books[0]).toMatchObject({id:2,coverUrl:text.image.url,coverEdition:{editionId:20,nonAudio:true},reviewsCount:50,genres:['Fantasy']});
 expect(h.calls.at(-1).body.query).toContain('default_cover_edition');
});

test('identity resolver rejects the concert recording and audio editions while allowing the Hobbit alternate title',async()=>{
 const api=isbnHarness().load('supabase/functions/_shared/isbndb.ts');
 const concert=api.adaptIsbnDbBook(isbnBook({title:"The Hitchhiker's Guide to the Galaxy: Douglas Adams Live in Concert",authors:['Douglas Adams'],binding:'Audio CD'}));
 expect(api.identityMatches(concert,"The Hitchhiker's Guide to the Galaxy",'Douglas Adams')).toBe(false);
 const audio=api.adaptIsbnDbBook(isbnBook({title:"The Hitchhiker's Guide to the Galaxy",authors:['Douglas Adams'],binding:'Audio CD'}));
 expect(api.identityMatches(audio,"The Hitchhiker's Guide to the Galaxy",'Douglas Adams')).toBe(false);
 const hobbit=api.adaptIsbnDbBook(isbnBook({title:'The Hobbit or There and Back Again',authors:['J. R. R. Tolkien'],binding:'Paperback'}));
 expect(api.identityMatches(hobbit,'The Hobbit','J. R. R. Tolkien')).toBe(true);
});

test.each(['hardcover-trending','hardcover-recent-releases'])('%s keeps primary work art with no edition ISBN or cover fields',async endpoint=>{
 const h=harness();
 const novel={id:2,title:'A Novel',image:{url:'https://assets.hardcover.app/work-primary.jpg'},default_physical_edition:{id:50,title:'A Novel',language:{code2:'en'},reading_format:{format:'Physical Book'}},contributions:[{contribution:'Author',author:{name:'Writer'}}],editions:[]};
 h.setUpstream(async(_url,_init,body)=>body.query.includes('GetTrendingBooks')?{data:{page0:{ids:[2]}}}:{data:{books:[novel]}});
 const result=await h.request(endpoint,{});
 expect(result.books[0]).toMatchObject({coverUrl:novel.image.url,coverEdition:null,coverProof:{version:2,source:'hardcover_work_image',hardcoverBookId:2,url:novel.image.url},isbns:[]});
});

test('title fallback hydrates authoritative stats once instead of caching missing search-document counts',async()=>{
 const h=harness(), input={books:[{googleBookId:'hg',title:'The Hunger Games (The Hunger Games, 1)',authors:['Collins, Suzanne'],isbns:[]}],allowTitleFallback:true};
 h.setUpstream(async(_url,_init,body)=>body.query.includes('HardcoverSearchStats')?{data:{books:[{id:123,title:'The Hunger Games',rating:4.2,ratings_count:7123,reviews_count:321,users_count:10000,contributions:[{author:{name:'Suzanne Collins'}}]}]}}:{data:{book0:{results:{hits:[{document:{id:123,title:'The Hunger Games',author_names:['Suzanne Collins'],users_count:10000}}]}}}});
 const result=await h.request('hardcover-search-popularity',input);
 expect(result.popularity.hg).toMatchObject({rating:4.2,ratingsCount:7123,reviewsCount:321,usersCount:10000});
 expect(h.calls).toHaveLength(2);expect(h.calls[1].body.variables.ids).toEqual([123]);
 await h.request('hardcover-search-popularity',input);expect(h.calls).toHaveLength(2);
 const detail=await h.request('hardcover-search-popularity',{...input,books:[{...input.books[0],googleBookId:'different_edition',isbns:['9781111111111']}]});
 expect(detail.popularity.different_edition.ratingsCount).toBe(7123);expect(h.calls).toHaveLength(2);
});

test('an unrated ISBN-linked duplicate cannot hide a more popular same-title same-author work',async()=>{
 const h=harness(),title='Dungeon Crawler Carl';
 const duplicate={...hcBook('9781111111111',1,title),rating:null,ratings_count:0,users_count:1};
 const popular={...hcBook('9782222222222',2,title),rating:4.5,ratings_count:8000,users_count:12000};
 h.setUpstream(async(_url,_init,body)=>body.query.includes('HardcoverSearchStats')?{data:{books:[popular]}}:body.query.includes('HardcoverSearchBatch')?{data:{book0:{results:{hits:[{document:{id:2,title,author_names:['Author'],users_count:12000}}]}}}}:{data:{books:[duplicate]}});
 const input={books:[book('carl','9781111111111',title)],allowTitleFallback:true};
 const result=await h.request('hardcover-search-popularity',input);
 expect(result.popularity.carl).toMatchObject({hardcoverBookId:2,rating:4.5,ratingsCount:8000,usersCount:12000});
 expect(h.calls).toHaveLength(3);
 await h.request('hardcover-search-popularity',input);expect(h.calls).toHaveLength(3);
});

test('negative ISBN details expire after six hours while positive details keep thirty days', async () => {
  const h = isbnHarness(); h.setUpstream(async () => null);
  await h.request('google-books-detail', {volumeId:'nv_9780134093413'});
  const row = h.rows.get('isbndb:book:v2:9780134093413');
  expect(Date.parse(row.expires_at)-Date.parse(row.fetched_at)).toBeLessThan(7*3600000);
  row.fetched_at = new Date(Date.now()-7*3600000).toISOString();
  row.expires_at = row.stale_until = new Date(Date.now()+30*86400000).toISOString();
  h.locks.clear(); h.setUpstream(async () => ({book:isbnBook()}));
  expect((await h.request('google-books-detail',{volumeId:'nv_9780134093413'})).data.volumeInfo.title).toBe('Campbell Biology');
  expect(h.calls).toHaveLength(2);
  expect(Date.parse(h.rows.get('isbndb:book:v2:9780134093413').expires_at)-Date.now()).toBeGreaterThan(29*86400000);
});
test('stale complete details refresh metadata while retaining original edition artwork', async () => {
  const h=isbnHarness(), id='nv_9780134093413';
  const old={id,volumeInfo:{title:'Campbell Biology',authors:['Jane B. Reece'],pageCount:100,imageLinks:{thumbnail:'https://images.isbndb.com/original.jpg'}}};
  h.legacy.push({provider_book_id:id,isbn_13:'9780134093413',metadata:old,detail_complete:true});
  h.setCatalog([{google_book_id:id,metadata:old,detail_complete:true,fetched_at:new Date(Date.now()-31*86400000).toISOString()}]);
  const result=await h.request('google-books-detail',{volumeId:id});
  expect(result.data.volumeInfo.pageCount).toBe(1488);
  expect(result.data.volumeInfo.imageLinks).toEqual(old.volumeInfo.imageLinks);
  expect(h.calls).toHaveLength(1);
  const stored=h.rows.get('isbndb:book:v2:9780134093413');
  expect(stored.response_json.volumeInfo.imageLinks).toEqual(old.volumeInfo.imageLinks);
});
test('fresh complete catalog detail stays a zero-provider read and expired detail survives an outage', async () => {
  const h=isbnHarness(),id='nv_9780134093413',metadata={id,volumeInfo:{title:'Campbell Biology',authors:['Jane B. Reece'],imageLinks:{thumbnail:'https://images.isbndb.com/original.jpg'}}};
  h.legacy.push({provider_book_id:id,isbn_13:'9780134093413',metadata,detail_complete:true});
  h.setCatalog([{google_book_id:id,metadata,detail_complete:true,fetched_at:new Date().toISOString()}]);
  expect((await h.request('google-books-detail',{volumeId:id})).data.volumeInfo.imageLinks).toEqual(metadata.volumeInfo.imageLinks);
  expect(h.calls).toHaveLength(0);
  h.setCatalog([{google_book_id:id,metadata,detail_complete:true,fetched_at:new Date(Date.now()-31*86400000).toISOString()}]);
  h.setUpstream(async()=>{throw new Error('offline');});
  expect((await h.request('google-books-detail',{volumeId:id})).data.volumeInfo.imageLinks).toEqual(metadata.volumeInfo.imageLinks);
});

test('ISBNdb refresh preserves usable artwork but empty or placeholder snapshots cannot block newly supplied art',()=>{
 const api=isbnHarness().load('supabase/functions/_shared/isbndb.ts');
 const good={thumbnail:'https://images.isbndb.com/covers/good.jpg'};
 expect(api.retainedIsbnDbImageLinks({},good)).toEqual(good);
 expect(api.retainedIsbnDbImageLinks({thumbnail:'https://images.isbndb.com/no-cover.jpg'},good)).toEqual(good);
 expect(api.retainedIsbnDbImageLinks(good,{thumbnail:'https://images.isbndb.com/new.jpg'})).toEqual(good);
 expect(api.stableIsbnDbCover('https://images.isbndb.com/covers/good.jpg?X-Amz-Signature=abc')).toBeUndefined();
});

test('tokenized old Google artwork cannot replace a current stable ISBNdb image on revalidation',()=>{
 const api=isbnHarness().load('supabase/functions/_shared/isbndb.ts');
 const modern={thumbnail:'https://images.isbndb.com/covers/4412063482758.jpg'};
 expect(api.retainedIsbnDbImageLinks({large:'https://books.google.com/books/content?id=old&imgtk=expired'},modern)).toEqual(modern);
 expect(api.retainedIsbnDbImageLinks({thumbnail:'https://books.google.com/books/content?id=old&zoom=1'},modern)).toEqual({thumbnail:'https://books.google.com/books/content?id=old&zoom=1'});
});

test('warm duplicate provider IDs load ISBNdb details rather than an older Google image without an upstream request',async()=>{
 const h=isbnHarness();
 const id='7g4GFBzTI6QC',isbn='9781601422088';
 const modern={id,source:{provider:'isbndb',isbn13:isbn},volumeInfo:{title:'In a Pit with a Lion on a Snowy Day',authors:['Mark Batterson'],language:'en',imageLinks:{thumbnail:'https://images.isbndb.com/covers/4412063482758.jpg'},industryIdentifiers:[{type:'ISBN_13',identifier:isbn}]}};
 const old={...modern,source:{provider:'google_books'},volumeInfo:{...modern.volumeInfo,imageLinks:{large:'https://books.google.com/books/content?id=old&imgtk=old-image-token'}}};
 h.legacy.push({provider:'google_books',provider_book_id:id,isbn_13:isbn,detail_complete:true,metadata:old},{provider:'isbndb',provider_book_id:id,isbn_13:isbn,detail_complete:true,metadata:modern});
 h.setCatalog([{google_book_id:id,fetched_at:new Date().toISOString(),metadata:old}]);
 const result=await h.request('google-books-detail',{volumeId:id});
 expect(result.data.volumeInfo.imageLinks.thumbnail).toBe(modern.volumeInfo.imageLinks.thumbnail);
 expect(result.data.source.provider).toBe('isbndb');expect(h.calls).toHaveLength(0);
});

test('ISBNdb terminal metadata distinguishes a cold API call from repeat cache hits',async()=>{
 const h=harness();h.env.NOVORI_BOOK_PROVIDER='isbndb';h.env.ISBNDB_API_KEY='isbn';
 h.setUpstream(async()=>({books:[{isbn13:'9781601429292',title:'Known Novel',authors:['Writer'],language:'en',image:'https://images.isbndb.com/covers/art.jpg'}]}));
 const first=await h.request('google-books-search',{query:'Known Novel'});
 const second=await h.request('google-books-search',{query:'Known Novel'});
 expect(first.cache.status).toBe('miss');expect(first.cacheTrace.upstream.isbndb).toBe(1);
 expect(second.cache.status).toBe('hit');expect(second.cacheTrace.upstream).toEqual({});expect(h.isbnRequests).toBe(1);
});
test('confirmed Hardcover title/author no-match is reused across different edition ISBNs',async()=>{
 const h=harness();h.setUpstream(async()=>({data:{books:[],book0:{results:{hits:[]}}}}));
 const request=(id,isbn)=>h.request('hardcover-search-popularity',{allowTitleFallback:true,books:[{googleBookId:id,title:'An Unmatched Novel',authors:['Example Writer'],isbns:[isbn]}]});
 await request('one','9781601429292');const coldCalls=h.calls.length;
 const warm=await request('two','9781601422088');
 expect(coldCalls).toBeGreaterThan(0);expect(h.calls.length).toBe(coldCalls);expect(warm.popularity).toEqual({});expect(warm.cacheTrace.upstream).toEqual({});
});
test('schema-invalid GraphQL queries get a day-long cooldown rather than recurring every five minutes',async()=>{
 const h=harness();h.setUpstream(async()=>({errors:[{message:'unsupported field',extensions:{code:'validation-failed'}}]}));
 const init={body:JSON.stringify({query:'query Invalid { unsupported }'})};
 await expect(h.api.cachedHardcoverFetch(h.admin,'https://api.hardcover.app/v1/graphql',init,10000,30000)).rejects.toThrow('GraphQL');
 const retry=[...h.rows.values()].find(row=>row.response_json.retry===true);
 expect(Date.parse(retry.expires_at)-Date.now()).toBeGreaterThan(23*3600000);
 await expect(h.api.cachedHardcoverFetch(h.admin,'https://api.hardcover.app/v1/graphql',init,10000,30000)).rejects.toThrow('cooling down');expect(h.calls).toHaveLength(1);
});
test('simultaneous different editions in one popularity batch share the verified-work lookup',async()=>{
 const h=harness();h.setUpstream(async()=>({data:{books:[],book0:{results:{hits:[]}}}}));
 await h.request('hardcover-search-popularity',{allowTitleFallback:true,books:[
  {googleBookId:'edition-one',title:'Another Unmatched Novel',authors:['Example Writer'],isbns:['9781601429292']},
  {googleBookId:'edition-two',title:'Another Unmatched Novel',authors:['Example Writer'],isbns:['9781601422088']},
 ]});
 expect(h.calls).toHaveLength(2); // one ISBN batch and one title batch, no repeated work.
 const keys=[...h.rows.keys()].filter(key=>key.includes('work:v5:'));expect(keys).toHaveLength(1);
});
test('a cache filled after the initial read but before lease acquisition skips a second provider load',async()=>{
 const h=harness();const rpc=h.admin.rpc;
 h.admin.rpc=async(name,args)=>{
  const result=await rpc(name,args);
  if(name==='novori_claim_api_cache_refresh')h.rows.set('hardcover_series:series:test',{response_json:{known:true},fetched_at:new Date().toISOString(),expires_at:new Date(Date.now()+10000).toISOString(),stale_until:new Date(Date.now()+30000).toISOString()});
  return result;
 };
 const load=jest.fn(async()=>({known:false}));
 expect(await h.api.cachedProviderValue({...options(h),load})).toEqual({known:true});expect(load).not.toHaveBeenCalled();expect(h.calls).toHaveLength(0);
});

test('series taps route a verified edition through normal book detail and reuse both provider caches', async () => {
  const h = isbnHarness();
  const title = 'Winter Charts';
  const author = 'Lena Grant';
  const isbn = '9780134093413';
  h.setUpstream(async (url, _init, body) => {
    if (url.includes('hardcover.app')) {
      expect(body.query).toContain('SeriesReadingEditions');
      expect(body.variables).toEqual({bookId:17});
      return {data:{books:[{
        id:17,title,contributions:[{author:{name:author}}],
        book_series:[{series:{id:36,name:'Mapmakers'}}],
        editions:[{isbn_13:isbn,language:null,physical_format:'hardcover'}],
      }]}};
    }
    if (url.endsWith('/book/' + isbn)) return {book:isbnBook({title,authors:[author],binding:'hardcover'})};
    return {books:[],total:0};
  });
  const body = {mode:'resolve-edition',seriesId:36,bookId:17};
  const response = await h.request('hardcover-series', body);
  expect(response.book).toMatchObject({id:'nv_' + isbn,volumeInfo:{title,language:'en'}});
  const detail = await h.request('google-books-detail', {volumeId:response.book.id});
  expect(detail.data).toMatchObject({id:response.book.id,volumeInfo:{title,language:'en'}});
  const exactCalls = h.calls.filter(row => row.url.endsWith('/book/' + isbn)).length;
  expect((await h.request('hardcover-series', body)).book.id).toBe(response.book.id);
  expect(h.calls.filter(row => row.url.endsWith('/book/' + isbn))).toHaveLength(exactCalls);
  expect(exactCalls).toBe(1);
  expect(h.hardcoverRequests).toBe(1);
  expect(h.catalogWrites).toEqual([]);
  expect((await h.request('hardcover-series', {...body,seriesId:99})).book).toBeNull();
});

test('a verified Hardcover reading edition takes a normal detail route when ISBNdb has no record', async () => {
  const h = isbnHarness();
  const isbn = '9781958968123';
  h.setUpstream(async (url, _init, body) => {
    if (url.includes('hardcover.app')) {
      const hasEdition = body.variables.bookId === 31;
      const title = hasEdition ? 'Curse The Heart' : 'Bleed The Vow';
      return {data:{books:[{
        id:body.variables.bookId,title,contributions:[{author:{name:'Emily Blackwood'}}],
        book_series:[{series:{id:23,name:'Mystics of Ashora'}}],
        editions:hasEdition ? [{title:'Curse the Heart: Mystics of Ashora Book 2',isbn_13:isbn,
          language:{code2:'en'},physical_format:'Paperback',release_date:'2026-06-11'}] : [],
      }]}};
    }
    if (url.includes('/book/')) return new Response(null,{status:404});
    return {books:[],total:0};
  });
  const req = bookId => h.request('hardcover-series',{mode:'resolve-edition',seriesId:23,bookId});
  const result = await req(31);
  expect(result.book).toMatchObject({id:`nv_${isbn}`,source:{provider:'hardcover',isbn13:isbn},
    volumeInfo:{title:'Curse The Heart',language:'en'}});
  expect((await h.request('google-books-detail',{volumeId:result.book.id})).data).toEqual(result.book);
  const search = await h.request('google-books-search', {query:'Curse the Heart by Emily Blackwood'});
  expect(search.data.items).toEqual([result.book]);
  expect(h.hardcoverRequests).toBe(1);
  expect((await req(32)).book).toBeNull();
  expect(h.catalogWrites).toEqual([]);
});

test('series resolver discovers an ISBN absent from Hardcover via scoped title search and full detail', async () => {
 const h=isbnHarness();
 const isbn='9798195073749', title='Curse the Heart', authors=['Emily Blackwood'];
 h.setUpstream(async(url,_init,body)=>{
  if(url.includes('hardcover.app')) return {data:{books:[{
   id:31,title,contributions:[{author:{name:authors[0]}}],
   book_series:[{series:{id:23,name:'Mystics of Ashora'}}],editions:[],
  }]}};
  if(url.endsWith('/book/'+isbn)) return {book:isbnBook({isbn13:isbn,title,authors,synopsis:'Full edition description'})};
  if(new URL(url).searchParams.get('column')==='title') return {
   books:[isbnBook({isbn13:isbn,title,authors,language:undefined})],total:1,
  };
  return {books:[],total:0};
 });
 const body={mode:'resolve-edition',seriesId:23,bookId:31};
 expect((await h.request('hardcover-series',body)).book).toMatchObject({
  id:'nv_'+isbn,volumeInfo:{language:'en',description:'Full edition description'},
 });
 const calls=h.calls.length;
 expect((await h.request('hardcover-series',body)).book.id).toBe('nv_'+isbn);
 expect(h.calls).toHaveLength(calls);
});

test('verified series corrections match exact editions and open members without Hardcover', async () => {
 const h = isbnHarness();
 const titles = [
  'The Ballad of Phoenix and Monsters',
  'The Ballad of Phoenix and the Cursed Heirs',
  'The Ballad of Phoenix and Fallen Kings',
 ];
 const isbns = ['9798266280014', '9798196054730', '9798996944910'];
 const authors = [['Robbins, M.N.'], ['Robbins, M. N.'], ['Robbins, Merry']];
 const request = (body) => h.request('hardcover-series', body);
 let series;
 for (let i=0;i<3;i++) {
  const result = await request({isbn:isbns[i],title:titles[i],authors:authors[i]});
  expect(result.series).toMatchObject({name:'Ballad of Phoenix',currentPosition:i+1});
  expect(result.books.map(book=>book.title)).toEqual(titles);
  series = result;
 }
 expect(h.calls).toHaveLength(0);
 const [,,third] = series.books;
 h.setUpstream(async url => {
  expect(url).toBe('https://api2.isbndb.com/book/'+isbns[2]);
  return {book:isbnBook({isbn13:isbns[2],title:titles[2],authors:authors[2]})};
 });
 expect((await request({mode:'resolve-edition',seriesId:series.series.id,bookId:third.id})).book.id).toBe('nv_'+isbns[2]);
 expect((await request({mode:'resolve-edition',seriesId:series.series.id,bookId:third.id+99})).book).toBeNull();
 expect(h.calls).toHaveLength(1);
});

test('catalog corrections reject lookalike titles, conflicting metadata and mixed member ISBNs', () => {
 const h = isbnHarness();
 const {findCorrectedSeries} = h.load('supabase/functions/_shared/verified-series-corrections.ts');
 const title = 'The Ballad of Phoenix and Monsters';
 const author = ['M. N. Robbins'];
 const isbn = '9798266280014';
 expect(findCorrectedSeries([],title,author)).toBeNull();
 expect(findCorrectedSeries([isbn],title,['Different Author'])).toBeNull();
 expect(findCorrectedSeries([isbn],title+' Workbook',author)).toBeNull();
 expect(findCorrectedSeries([isbn,'9798196054730'],title,author)).toBeNull();
});
