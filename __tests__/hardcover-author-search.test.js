const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const { seriesMemberKeys } = require('../supabase/functions/_shared/series-membership-cache');

const compiled = ts.transpileModule(fs.readFileSync('supabase/functions/hardcover-search-popularity/index.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

const title = 'The Well of Ascension';
const author = 'Brandon Sanderson';
const alias = title + ': Book Two of Mistborn (Mistborn (2))';
const seriesIsbn = '9781250868299';
const aliasIsbn = '9781250318572';
const workId = 204;
const series = { id: 51, name: 'The Original Trilogy', slug: 'the-mistborn-saga-the-original-trilogy' };
const book = (id = workId, name = title, isbn = seriesIsbn, writer = author) => ({
  id, title: name, rating: 4.39, ratings_count: 3512, reviews_count: 73, users_count: 8300,
  contributions: [{author: {name: writer}}], editions: [{isbn_13: isbn}],
});
const edition = (id, isbn, name = title, writer = author, language = 'en') => ({
  id, source: {provider:'isbndb', isbn13:isbn}, volumeInfo: {
    title:name, authors:[writer], language, industryIdentifiers:[{type:'ISBN_13',identifier:isbn}],
  },
});
const searchDocument = row => ({document:{id:row.id,title:row.title,author_names:row.contributions.map(x=>x.author.name)}});
const input = {googleBookId:'printing',title,authors:[author],isbns:[aliasIsbn],resolveWork:true,seriesLabelAlias:true};

function makeHandler({ cacheRows = [], editionRows = [], upstream, claim = async () => ({acquired:true}) }) {
  const providerCalls = [];
  const reads = [];
  const writes = [];
  const cached = new Map();
  const cacheLookups = [];
  let serve;
  const makeRow = value => ({response_json:value, expires_at:'2099-01-01', stale_until:'2099-01-01', fetched_at:new Date().toISOString()});
  const admin = {
    from(table) {
      reads.push(table);
      let rows = table === 'book_api_cache' ? [
        ...cacheRows,
        ...Array.from(cached, ([key, row]) => ({
          provider:key.slice(0,key.indexOf(':')), request_key:key.slice(key.indexOf(':')+1), ...row,
        })),
      ] : editionRows.slice();
      return {
        select() { return this; },
        eq(column,value) { rows = rows.filter(row=>row[column]===value); return this; },
        in(column,values) {
          if (table === 'book_api_cache' && column === 'request_key' && values[0]?.startsWith('search-work-edition:')) {
            cacheLookups.push(values);
          }
          rows = rows.filter(row=>values.includes(row[column]));
          return this;
        },
        gt(column,value) { rows = rows.filter(row=>row[column]>value); return this; },
        order() { return this; },
        then(resolve) { return Promise.resolve({data:rows,error:null}).then(resolve); },
      };
    },
  };

  vm.runInNewContext(compiled, {
    Request, Response, console: {error:jest.fn()}, crypto: {randomUUID:()=> 'request-id'}, exports:{},
    Deno: {env:{get:()=> 'fixture-token'}, serve:fn=>{serve=fn;}},
    require(name) {
      if (name.endsWith('/provider-observability.ts')) return {providerTrace:()=>({})};
      if (name.endsWith('/api-cache-guard.ts')) return {
        claimApiCacheRefresh:claim,
      };
      if (name.endsWith('/provider-cache.ts')) return {
        createCacheAdmin:()=>admin, requireReader:async()=>({id:'fixture-reader'}),
        cacheDigest:async value=>JSON.stringify(value),
        readProviderCache:async(_admin,provider,key)=>cached.get(provider+':'+key),
        recordHit:async()=>{},
        writeProviderCache:async(_admin,provider,key,value)=>{
          writes.push({provider,key,value});
          cached.set(provider+':'+key,makeRow(value));
        },
        cachedProviderValue:async ({provider,key,load}) => {
          const cacheKey = provider+':'+key;
          if (cached.has(cacheKey)) return cached.get(cacheKey).response_json;
          const result = await load();
          cached.set(cacheKey,makeRow(result));
          return result;
        },
        cachedHardcoverFetch:async(_admin,_url,init)=>{
          const {query,variables} = JSON.parse(init.body);
          const kind = query.match(/query (\w+)/)[1];
          providerCalls.push({kind,variables});
          return Response.json(await upstream(kind,variables));
        },
      };
      if (name.endsWith('/author-search-catalog.ts')) return require('../supabase/functions/_shared/author-search-catalog');
      if (name.endsWith('/series-lookup.ts')) return require('../supabase/functions/_shared/series-lookup');
      if (name.endsWith('/book-edition-metadata.ts')) return require('../supabase/functions/_shared/book-edition-metadata');
      throw Error(name);
    },
  });

  return {
    providerCalls, reads, writes, cacheLookups,
    async request(books = [input], extra = {resolveWorks:true}) {
      const response = await serve(new Request('https://fixture.test/popularity', {
        method:'POST', body:JSON.stringify({books, allowTitleFallback:true, ...extra}),
      }));
      return {status:response.status, data:await response.json()};
    },
  };
}

function cachedSeries(member, memberIndex = member) {
  const sourceKey = 'series:v7:fixture';
  return [
    {provider:'hardcover_series',expires_at:'2099-01-01',request_key:sourceKey,response_json:{series,books:[member]}},
    ...seriesMemberKeys(member).map(request_key=>({
      provider:'hardcover_series',expires_at:'2099-01-01',request_key,response_json:{series,member:memberIndex,sourceKey},
    })),
  ];
}

const catalogRow = value => ({provider:'isbndb',provider_book_id:value.id,isbn_13:value.source.isbn13,metadata:value});

test('warm series evidence targets the same work and selects the previously resolved reading edition in one batch', async () => {
 const member = {id:workId,title,authors:[author],position:2,isbns:[seriesIsbn]};
 const cachedPrinting = edition('verified-series-edition',seriesIsbn);
 const cacheRows = cachedSeries(member,{...member,id:undefined}); // Compatibility with older membership rows.
 cacheRows.push({provider:'hardcover_series',expires_at:'2099-01-01',request_key:'resolved-edition:v1:51:204',response_json:cachedPrinting});
 const mock = makeHandler({cacheRows,upstream:async(kind,variables)=>{
   expect(kind).toBe('HardcoverByIsbn');
   expect(variables).toEqual({isbns:[aliasIsbn],ids:[workId]});
   return {data:{books:[book(90,alias,aliasIsbn),book()]}};
 }});
 const response = await mock.request();
 expect(response.status).toBe(200);
 expect(response.data.popularity.printing).toMatchObject({
   hardcoverBookId:workId,rating:4.39,ratingsCount:3512,reviewsCount:73,work:{title,isbns:[seriesIsbn]},
 });
 expect(response.data.catalogEditions.printing).toMatchObject({id:'verified-series-edition',volumeInfo:{title}});
 expect(mock.providerCalls).toHaveLength(1);
 expect(mock.reads).not.toContain('book_editions');

 await mock.request();
 expect(mock.providerCalls).toHaveLength(1);
 expect(mock.writes.every(write=>write.provider==='hardcover_popularity')).toBe(true);
});

test('a cold ISBN label hit cannot outrank the verified bare-title work, and a usable cached ISBN is selected', async () => {
 const printing = {...book(101,alias,aliasIsbn),rating:null,ratings_count:0};
 const canonical = book();
 const wrongAuthor = book(300,title,seriesIsbn,'Brandon Other Sanderson');
 const wrongProduct = book(400,title + ' Graphic Novel',seriesIsbn);
 const mock = makeHandler({
  editionRows:[catalogRow(edition('wrong-language',seriesIsbn,title,author,'es')),
    catalogRow(edition('wrong-author',seriesIsbn,title,'Other Author')),
    catalogRow(edition('cached-edition',seriesIsbn))],
  upstream:async(kind,variables)=>{
   if (kind==='HardcoverByIsbn') return {data:{books:[printing]}};
   if (kind==='HardcoverSearchBatch') return {data:{book0:{results:{hits:[printing,wrongAuthor,wrongProduct,canonical].map(searchDocument)}}}};
   expect(kind).toBe('HardcoverSearchStats');
   expect(variables.ids).toEqual([101,204]);
   return {data:{books:[printing,canonical]}};
  },
 });
 const {status,data} = await mock.request();
 expect(status).toBe(200);
 expect(data.popularity.printing).toMatchObject({hardcoverBookId:workId,rating:4.39,work:{title,isbns:[seriesIsbn]}});
 expect(data.catalogEditions.printing).toMatchObject({id:'cached-edition'});
 expect(mock.providerCalls.map(call=>call.kind)).toEqual(['HardcoverByIsbn','HardcoverSearchBatch','HardcoverSearchStats']);
 expect(mock.reads.filter(table=>table==='book_editions')).toHaveLength(1);
});

test('several verified work matches are fetched together with no per-book provider fan-out', async () => {
 const books = Array.from({length:40},(_,i) => ({
   googleBookId:'edition'+i,title:'Novel '+i,authors:[author],isbns:[],resolveWork:true,
 }));
 const hits = books.map((seed,i)=>book(500+i,seed.title));
 const mock = makeHandler({upstream:async(kind,variables)=>{
  if (kind==='HardcoverSearchBatch') {
   expect(Object.values(variables)).toHaveLength(40);
   return {data:Object.fromEntries(hits.map((row,i)=>['book'+i,{results:{hits:[searchDocument(row)]}}]))};
  }
  expect(kind).toBe('HardcoverSearchStats');
  expect(variables.ids).toHaveLength(40);
  return {data:{books:hits}};
 }});
 const {status,data} = await mock.request(books);
 expect(status).toBe(200);
 expect(Object.keys(data.popularity)).toHaveLength(40);
 expect(mock.providerCalls.map(call=>call.kind)).toEqual(['HardcoverSearchBatch','HardcoverSearchStats']);
 await mock.request(books);
 expect(mock.providerCalls).toHaveLength(2);
});

test('ambiguous title-only works and a similarly named contributor do not get linked', async () => {
 const first = book(201), second = book(202);
 const differentAuthor = book(203,title,seriesIsbn,'Brandon Other Sanderson');
 const mock = makeHandler({upstream:async(kind)=>kind==='HardcoverSearchBatch'
   ? {data:{book0:{results:{hits:[first,second,differentAuthor].map(searchDocument)}}}}
   : {data:{books:[first,second,differentAuthor]}}});
 const {status,data} = await mock.request([{...input,isbns:[]}]);
 expect(status).toBe(200);
 expect(data.popularity).toEqual({});
 expect(data.catalogEditions).toBeUndefined();
});

test('failed Hardcover responses do not become a cached no-match', async () => {
 let attempts = 0;
 const mock = makeHandler({upstream:async()=>{attempts++; return {errors:[{message:'provider unavailable'}]};}});
 expect((await mock.request()).status).toBe(503);
 expect((await mock.request()).status).toBe(503);
 expect(attempts).toBe(2);
 expect(mock.writes).toEqual([]);
});

test('new series evidence refreshes a prior author match and exposes an ISBN verified during the series opening', async () => {
 const cacheRows = [];
 const original = {...book(103,alias,aliasIsbn)};
 const mock = makeHandler({cacheRows, upstream:async(kind,variables)=>{
   if (kind==='HardcoverByIsbn') return {data:{books:variables.ids ? [book()] : [original]}};
   if (kind==='HardcoverSearchBatch') return {data:{book0:{results:{hits:[]}}}};
   throw Error('Unexpected provider request');
 }});
 expect((await mock.request()).data.popularity.printing.hardcoverBookId).toBe(103);

 cacheRows.push(...cachedSeries({id:workId,title,authors:[author],position:2,isbns:[seriesIsbn]}));
 const resolved = edition('series-opening-verified-elsewhere',aliasIsbn);
 cacheRows.push({provider:'hardcover_series',expires_at:'2099-01-01',request_key:'resolved-edition:v1:51:204',response_json:resolved});
 const {status,data} = await mock.request();
 expect(status).toBe(200);
 expect(data.popularity.printing).toMatchObject({hardcoverBookId:workId,work:{isbns:[aliasIsbn,seriesIsbn]}});
 expect(data.catalogEditions.printing.id).toBe(resolved.id);
 const calls = mock.providerCalls.length;
 await mock.request();
 expect(mock.providerCalls).toHaveLength(calls);
});

test('a cold lookup finds the verifiable series member even if ISBNdb only returned an alternate printing', async () => {
 const wrongWork = book(101,title,aliasIsbn);
 const correctWork = {...book(), book_series:[{position:2,series}]};
 const mock = makeHandler({upstream:async(kind)=>{
  if (kind==='HardcoverByIsbn') return {data:{books:[wrongWork]}};
  if (kind==='HardcoverSearchBatch') return {data:{book0:{results:{hits:[wrongWork,correctWork].map(searchDocument)}}}};
  return {data:{books:[wrongWork,correctWork]}};
 }});
 const {status,data} = await mock.request();
 expect(status).toBe(200);
 expect(data.popularity.printing).toMatchObject({hardcoverBookId:workId,rating:4.39,
   work:{title,series:{id:51,name:'The Original Trilogy',position:2}}});
 expect(data.catalogEditions).toEqual({});
 expect(mock.providerCalls.map(call=>call.kind)).toEqual(['HardcoverByIsbn','HardcoverSearchBatch','HardcoverSearchStats']);
});

test('known series membership can use a retained edition even if Hardcover is down', async () => {
 const member = {id:workId,title,authors:[author],position:2,isbns:[seriesIsbn]};
 const cacheRows = cachedSeries(member);
 const previouslyOpened = edition('stale-but-verified-printing',seriesIsbn,title,author,'und');
 cacheRows.push({provider:'hardcover_series',expires_at:'2001-01-01',stale_until:'2099-01-01',
   request_key:'resolved-edition:v1:51:204',response_json:previouslyOpened});
 const mock = makeHandler({cacheRows,upstream:async()=>({errors:[{message:'unavailable'}]})});
 const {status,data} = await mock.request();
 expect(status).toBe(200);
 expect(data.incomplete).toBe(true);
 expect(data.popularity.printing).toMatchObject({hardcoverBookId:workId,rating:null,
  work:{series:{id:51,position:2},resolvedSeriesEdition:true}});
 expect(data.catalogEditions.printing.id).toBe(previouslyOpened.id);
 expect(mock.writes).toEqual([]);
});

test('an already opened parent series can verify its sequel without a membership index', async () => {
 const member={id:workId,title,authors:[author],position:2,isbns:[seriesIsbn]};
 const cacheRows=[{provider:'hardcover_series',expires_at:'2099-01-01',
  request_key:'series:v7:'+series.slug+':1',response_json:{series,books:[member]}}];
 const mock=makeHandler({cacheRows,upstream:async(kind,variables)=>{
   expect(kind).toBe('HardcoverByIsbn');
   expect(variables.ids).toEqual([workId]);
   return {data:{books:[book()]}};
 }});
 const {data}=await mock.request();
 expect(data.popularity.printing).toMatchObject({hardcoverBookId:workId,work:{series:{id:51,position:2}}});
 expect(mock.providerCalls).toHaveLength(1);
});

test('a failed title lookup still returns the ISBN match that was already found', async () => {
 const first = {...input,googleBookId:'isbn-match',seriesLabelAlias:undefined};
 const second = {...input,googleBookId:'uncached',title:'A Different Title',isbns:[],seriesLabelAlias:undefined};
 const mock = makeHandler({upstream:async kind => kind === 'HardcoverByIsbn'
   ? {data:{books:[book(workId,title,aliasIsbn)]}}
   : {errors:[{message:'Title service unavailable'}]}});
 const { status, data } = await mock.request([first,second]);
 expect(status).toBe(200);
 expect(data.incomplete).toBe(true);
 expect(data.popularity).toMatchObject({'isbn-match':{hardcoverBookId:workId,rating:4.39}});
 expect(data.popularity).not.toHaveProperty('uncached');
 expect(mock.writes).toHaveLength(1);
 expect(mock.writes[0].value.value.rating).toBe(4.39);
});

test('an overlapping refresh serves available matches without polling for every busy book', async () => {
 const first = {...input,googleBookId:'isbn-match',seriesLabelAlias:undefined};
 const busy = Array.from({length:22}, (_, i) => ({...input,googleBookId:'busy'+i,
   title:'Busy Title '+i,isbns:[],seriesLabelAlias:undefined}));
 const mock = makeHandler({
   claim:async (_admin,_provider,key)=>({acquired:!key.includes('busytitle')}),
   upstream:async kind => {
     expect(kind).toBe('HardcoverByIsbn');
     return {data:{books:[book(workId,title,aliasIsbn)]}};
   },
 });
 const { status, data } = await mock.request([first,...busy]);
 expect(status).toBe(200);
 expect(data.incomplete).toBe(true);
 expect(Object.keys(data.popularity)).toEqual(['isbn-match']);
 expect(mock.cacheLookups.map(keys=>keys.length)).toEqual([23,22]);
 expect(mock.providerCalls).toHaveLength(1);
 expect(mock.writes).toHaveLength(1);
});
