const fs=require('fs'),path=require('path'),vm=require('vm'),ts=require('typescript');
const book=(id,author,title='The Perfect Son')=>({id,volumeInfo:{title,authors:[author],language:'en',imageLinks:{thumbnail:'https://covers.test/'+id}},saleInfo:{country:'US'}});
function load(items,responses={},popularity={},catalogEditions={},coverReply){
 const exports={};const calls=[];exports.searchCalls=calls;exports.popularityCalls=[];exports.coverCalls=[];
 vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname,'../src/lib/book-search.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{
 exports,console,URL,Date,Math,Map,Set,Promise,require:name=>{
 if(name.includes('book-work-details'))return require('../src/lib/book-work-details');
 if(name.includes('book-read-cache'))return require('../src/lib/book-read-cache');
 if(name==='./edition-pages')return require('../src/lib/edition-pages');
 if(name.includes('book-publication'))return require('../src/lib/book-publication');
 if(name.includes('book-genres'))return require('../supabase/functions/_shared/book-genres');
 if(name.includes('book-language'))return require('../supabase/functions/_shared/book-language');
 if(name.includes('book-edition-metadata'))return require('../supabase/functions/_shared/book-edition-metadata');
 if(name.includes('canonical-book-covers'))return{getCanonicalBookCoverRevision:()=>0,getCanonicalBookCover:()=>null,publishCatalogCovers:()=>{},resolveCanonicalBookCover:async()=>null};
 if(name==='./supabase')return{supabase:{functions:{invoke:async(name,{body})=>{if(name==='hardcover-search-popularity'){exports.popularityCalls.push(body);if(popularity instanceof Error)throw popularity;return{data:{popularity:typeof popularity==='function'?await popularity(body):popularity,catalogEditions}};}exports.coverCalls.push(body.volumeIds);return (typeof coverReply === 'function' ? await coverReply(body) : coverReply) ?? {data:{ok:true,data:{covers:{}}}};}}}};
 if(name==='./google-books')return{fetchGoogleBooksJson:async url=>{const params=new URL(url).searchParams;const query=params.get('q');calls.push(query);const response=responses[query+':'+params.get('startIndex')]??responses[query]??items;if(response instanceof Error)throw response;return{ok:true,status:200,data:JSON.parse(JSON.stringify(Array.isArray(response)?{items:response}:response))}}};
 if(name==='./book-covers')return{getBookCoverPlan:({imageLinks,existingCoverUrl})=>({primaryUrl:existingCoverUrl??imageLinks?.medium??imageLinks?.thumbnail??null})};
 throw Error(name);
 }});return exports;
}
test.each(['the perfect son freida','the perfect son freida mcfadden','the perfect son mcfadden','the perfect son by freida mcfadden'])('title plus author query keeps the intended book: %s',async query=>{
 const api=load([book('wrong1','Other Author'),book('freida','Freida McFadden'),book('wrong2','Another Author')]);
 const rows=await api.searchNovoriBooks(query);expect(rows.map(b=>b.id)).toEqual(['freida']);
});
test('title-only searches retain distinct books with the same title',async()=>{
 const api=load([book('wrong1','Other Author'),book('freida','Freida McFadden')]);
 expect((await api.searchNovoriBooks('the perfect son')).map(b=>b.id).sort()).toEqual(['freida','wrong1']);
});

test('the shared app search shows the recovered physical edition for an exact title and full author', async () => {
  const title = 'Curse the Heart: Mystics of Ashora Book 2';
  const id = 'nv_9781958968123';
  const api = load([
    book('unrelated', 'Another Writer', 'Curse the Heart'),
    {...book(id, 'Emily Blackwood', title), source: {provider:'isbndb', isbn13:'9781958968123'}},
  ]);
  const result = await api.searchNovoriBooks('curse the heart Emily Blackwood');
  expect(result).toMatchObject([{id, volumeInfo: {title:'Curse the Heart', authors:['Emily Blackwood']}}]);
  expect(api.searchCalls).toEqual(['curse the heart Emily Blackwood']);
});

test.each([
  ['Curse the Heart', 'Emily Blackwood', '9798195073749', 'isbndb'],
  ['Winter Charts', 'Lena Grant', '9780134093413', 'hardcover'],
])('an exact title and author keeps %s when the provider omits language and country', async (title, author, isbn, provider) => {
  const id = `nv_${isbn}`;
  const edition = {
    id,
    source: { provider, isbn13: isbn },
    volumeInfo: { title, authors: [author], language: null, industryIdentifiers: [{ type: 'ISBN_13', identifier: isbn }] },
  };
  const query = `${title} ${author}`;
  expect((await load([edition]).searchNovoriBooks(query)).map(result => result.id)).toEqual([id]);
  const foreign = { ...edition, volumeInfo: { ...edition.volumeInfo, language: 'es' } };
  expect(await load([foreign]).searchNovoriBooks(query)).toEqual([]);
});

test('a partial author missing from broad results gets one scoped title/author search',async()=>{
 const scoped='intitle:"the perfect son" inauthor:"freida"';
 const api=load([book('wrong1','Other Author'),book('wrong2','Another Author')],{[scoped]:[book('freida','Freida McFadden')]});
 expect((await api.searchNovoriBooks('the perfect son Freida')).map(b=>b.id)).toEqual(['freida']);
 expect(api.searchCalls).toEqual(['the perfect son Freida',scoped]);
});
test('scoped-search failure preserves the original usable results',async()=>{
 const scoped='intitle:"the perfect son" inauthor:"freida"';
 const api=load([book('wrong1','Other Author')],{[scoped]:Error('Offline')});
 expect((await api.searchNovoriBooks('the perfect son Freida')).map(b=>b.id)).toEqual(['wrong1']);
 expect(api.searchCalls).toHaveLength(2);
});
test('a scoped result from another author cannot replace the original results',async()=>{
 const api=load([book('original','Other Author')],{'intitle:"the perfect son" inauthor:"freida"':[book('irrelevant','Another Author')]});
 expect((await api.searchNovoriBooks('the perfect son freida')).map(b=>b.id)).toEqual(['original']);
});
test('a matching first-name result avoids any extra search',async()=>{
 const api=load([book('freida','Freida McFadden')]);await api.searchNovoriBooks('the perfect son freida');expect(api.searchCalls).toHaveLength(1);
});
test('ordinary titles and explicit edition intent do not trigger author fallback',async()=>{
 const api=load([book('freida','Freida McFadden')]);
 await api.searchNovoriBooks('the perfect son');await api.searchNovoriBooks('the perfect son special edition');expect(api.searchCalls).toHaveLength(2);
});

test('same-title author conflicts rank established matched readership first without merging identities or covers',async()=>{
 const weak=book('lookalike','H.E. Carlton','Hunting Adeline');const original=book('original','H. D. Carlton','Hunting Adeline');
 const api=load([weak,original],{},{original:{usersCount:12000,rating:4.3,ratingsCount:9000}});
 const rows=await api.searchNovoriBooks('hunting Adeline');
 expect(rows.map(b=>b.id)).toEqual(['original','lookalike']);expect(rows[0].volumeInfo.imageLinks.thumbnail).toBe(original.volumeInfo.imageLinks.thumbnail);
 expect(rows[0].novoriWork.googleBookIds).toEqual(['original']);expect(rows[1].novoriWork.googleBookIds).toEqual(['lookalike']);
 expect(api.popularityCalls).toHaveLength(1);expect(api.popularityCalls[0].allowTitleFallback).toBe(true);expect(api.popularityCalls[0].books).toHaveLength(2);
});
test('unambiguous searches request cached Hardcover metadata for their ratings',async()=>{
 const api=load([book('original','H. D. Carlton','Hunting Adeline')]);await api.searchNovoriBooks('hunting Adeline');expect(api.popularityCalls).toHaveLength(1);
});
test('failure to resolve ambiguous author popularity preserves both results',async()=>{
 const api=load([book('a','H.E. Carlton','Hunting Adeline'),book('b','H. D. Carlton','Hunting Adeline')],{},Error('Network unavailable'));
 expect((await api.searchNovoriBooks('hunting Adeline')).map(b=>b.id)).toEqual(['a','b']);expect(api.popularityCalls).toHaveLength(1);
});

test('ISBNdb surname-first print edition replaces the MP3 CD representative without borrowing its narrator cover',async()=>{
 const audio={...book('audio','Freida McFadden'),source:{provider:'isbndb'},volumeInfo:{...book('audio','Freida McFadden').volumeInfo,pageCount:1,publishedDate:'2022',description:'MP3 CD Format "Mrs. Cass..."'}};
 const print={...book('print','McFadden, Freida'),source:{provider:'isbndb'},novoriEdition:{binding:'Paperback'},volumeInfo:{...book('print','McFadden, Freida').volumeInfo,pageCount:308,publishedDate:'2024-08-06'}};
 const rows=await load([audio,print]).searchNovoriBooks('The Perfect Son Freida');
 expect(rows).toHaveLength(1);expect(rows[0].id).toBe('print');
 expect(rows[0].volumeInfo.authors).toEqual(['Freida McFadden']);expect(rows[0].volumeInfo.pageCount).toBe(308);
 expect(rows[0].novoriWork.canonicalCoverUrl).toBe('https://covers.test/print');
 expect(rows[0].novoriWork.googleBookIds.sort()).toEqual(['print']);
});
test('ISBNdb audio-only results are excluded from Discover search',async()=>{
 const audio={...book('audio','Freida McFadden'),source:{provider:'isbndb'},novoriEdition:{binding:'MP3 CD'},volumeInfo:{...book('audio','Freida McFadden').volumeInfo,pageCount:1}};
 const rows=await load([audio]).searchNovoriBooks('The Perfect Son Freida');
 expect(rows).toEqual([]);
});

test('Discover and book pickers reuse completed normalized search results without sharing mutable selections',async()=>{
 const api=load([book('freida','Freida McFadden')]);
 const first=await api.searchNovoriBooks('The Perfect Son Freida');
 first[0].volumeInfo.title='Selection mutated';
 const next=await api.searchNovoriBooks('  the perfect son   freida  ');
 expect(next[0].volumeInfo.title).toBe('The Perfect Son');
 expect(api.searchCalls).toHaveLength(1);
});

test('Onyx Storm screenshot editions collapse into the plain-title result with its existing cover',async()=>{
 const titles=['Onyx Storm','Onyx Storm (Empyrean)','Onyx Storm (Engelstalige editie)','Onyx Storm DISCOVER THE FOLLOW-UP TO THE GLOBAL PHENOMENONS, FOURTH WING AND IRON FLAME!'];
 const items=titles.map((title,i)=>({...book('onyx'+i,'Rebecca Yarros',title),source:{provider:'isbndb'}}));
 const rows=await load([...items].reverse()).searchNovoriBooks('onyx storm');
 expect(rows).toHaveLength(1);expect(rows[0].id).toBe('onyx0');
 expect(rows[0].volumeInfo.title).toBe('Onyx Storm');
 expect(rows[0].novoriWork.googleBookIds).toHaveLength(4);
 expect(rows[0].novoriWork.canonicalCoverUrl).toBe('https://covers.test/onyx0');
});


test('exported ACOTAR catalog keeps products below the novel without merging product ISBNs',async()=>{
 const api=load(require('./fixtures/acotar-catalog.json'));
 const rows=await api.searchNovoriBooks('a court of thorns and roses');
 expect(rows.length).toBeGreaterThan(0);
 expect(rows[0].volumeInfo.title.toLowerCase()).toBe('a court of thorns and roses');
 expect(rows[0].volumeInfo.pageCount).toBeGreaterThanOrEqual(419);
 expect(rows[0].volumeInfo.pageCount).toBeLessThan(1000);
 expect(rows[0].novoriWork.isbns).not.toContain('9781635577716');
 expect(rows[0].novoriWork.isbns).not.toContain('9781526635204');
 expect(/calendar|colou?ring|dramatized|box set|roses [67]$/i.test(rows[0].volumeInfo.title)).toBe(false);
});
test('supplements and sets remain searchable when explicitly requested',async()=>{
 const api=load(require('./fixtures/acotar-catalog.json'));
 expect((await api.searchNovoriBooks('a court of thorns and roses calendar')).some(b=>/calendar/i.test(b.volumeInfo.title))).toBe(true);
 expect((await api.searchNovoriBooks('a court of thorns and roses box set')).some(b=>/box set/i.test(b.volumeInfo.title))).toBe(true);
});

 test('missing leading article repairs an incomplete same-author edition through cached searches',async()=>{
  const weak=book('weak','Sarah J. Maas','Court of Thorns and Roses');
  const complete=book('complete','Sarah J. Maas','A Court of Thorns and Roses');
  complete.volumeInfo.publishedDate='2015-05-05';
  const other=book('other','Other Author','A Court of Thorns and Roses');
  other.volumeInfo.publishedDate='2020';
  const api=load([weak],{'a court of thorns and roses':[complete,other],'an court of thorns and roses':[],'the court of thorns and roses':[]});
  const rows=await api.searchNovoriBooks('court of thorns and roses');
  expect(rows.map(row=>row.id)).toEqual(['complete']);
  expect(rows[0].volumeInfo.publishedDate).toBe('2015-05-05');
  expect(rows[0].novoriWork.canonicalCoverUrl).toBe('https://covers.test/complete');
  expect((await api.searchNovoriBooks('a court of thorns and roses'))[0].id).toBe('complete');
 });
 test('complete title matches avoid article repair requests',async()=>{
  const complete=book('complete','Sarah J. Maas','Court of Thorns and Roses');
  complete.volumeInfo.publishedDate='2015';
  const api=load([complete]);await api.searchNovoriBooks('court of thorns and roses');
  expect(api.searchCalls).toHaveLength(1);
 });
 test('article repair failure preserves the original usable edition',async()=>{
  const weak=book('weak','Sarah J. Maas','Court of Thorns and Roses');
  const api=load([weak],{'a court of thorns and roses':Error('Offline'),'an court of thorns and roses':[],'the court of thorns and roses':[]});
  expect((await api.searchNovoriBooks('court of thorns and roses'))[0].id).toBe('weak');
 });

 test('equal-ranked editions and results keep the same order when provider order changes', async()=>{
 const a=book('a','Freida McFadden'),z=book('z','Freida McFadden');
 const other=book('other','Another Author');
 const first=await load([z,other,a]).searchNovoriBooks('the perfect son');
 const second=await load([a,other,z]).searchNovoriBooks('the perfect son');
 expect(first.map(b=>b.id)).toEqual(second.map(b=>b.id));
 expect(first.some(b=>b.id==='a')).toBe(true);
 });


test('relevant novels rank by readership while journals remain below them',async()=>{
 const items=[book('journal','Publisher','Hunger Games Companion Journal'),book('less-read','Suzanne Collins','Hunger Games Catching Fire'),book('popular','Suzanne Collins','The Hunger Games')];
 const api=load(items,{}, {'journal':{usersCount:999999,rating:5},'less-read':{usersCount:100,rating:4},'popular':{usersCount:50000,rating:4}});
 const rows=await api.searchNovoriBooks('hunger games');
 expect(rows.map(row=>row.id)).toEqual(['popular','less-read','journal']);
 expect(api.popularityCalls[0].books.map(row=>row.googleBookId)).toContain('journal');
 await api.searchNovoriBooks('hunger games');
 expect(api.popularityCalls).toHaveLength(1);
});

test('popularity drives relevant broad title results ahead of lexical closeness',async()=>{
 const api=load([book('exact','Writer','Court'),book('popular','Writer','Court of Dreams')],{}, {exact:{usersCount:10,rating:4},popular:{usersCount:10000,rating:4}});
 expect((await api.searchNovoriBooks('court')).map(row=>row.id)).toEqual(['popular','exact']);
});

test('original Fourth Wing precedes its distinct graphic adaptation even when the adaptation is popular',async()=>{
 const novel=book('novel','Rebecca Yarros','Fourth Wing');
 novel.volumeInfo.publishedDate='2023-05-02';
 novel.volumeInfo.industryIdentifiers=[{type:'ISBN_13',identifier:'9781649374042'}];
 const graphic=book('graphic','Rebecca Yarros','Fourth Wing, the Graphic Novel: Volume One');
 graphic.volumeInfo.publishedDate='2026-05-05';
 graphic.volumeInfo.industryIdentifiers=[{type:'ISBN_13',identifier:'9781649379993'}];
 const api=load([graphic,novel],{}, {novel:{usersCount:50000,rating:4},graphic:{usersCount:90000,rating:5}});
 const rows=await api.searchNovoriBooks('fourth wing');
 expect(rows.map(row=>row.id)).toEqual(['novel','graphic']);
 expect(rows[0].novoriWork.key).not.toBe(rows[1].novoriWork.key);
 expect(rows[0].novoriWork.isbns).not.toEqual(rows[1].novoriWork.isbns);
});
test('explicit graphic novel searches preserve the adaptation identity',async()=>{
 const graphic=book('graphic','Rebecca Yarros','Fourth Wing, the Graphic Novel: Volume One');
 const rows=await load([graphic]).searchNovoriBooks('fourth wing graphic novel');
 expect(rows[0].volumeInfo.title).toContain('Graphic Novel');
});

test('equal saves rank by reviews before star rating or provider rating counts',async()=>{
 const low=book('low','Writer','Court of Dreams'),high=book('high','Writer','Court of Stars');
 low.volumeInfo.ratingsCount=999999; low.volumeInfo.averageRating=5;
 const rows=await load([low,high],{}, {low:{usersCount:1000,reviewsCount:10,rating:5},high:{usersCount:1000,reviewsCount:50,rating:3}}).searchNovoriBooks('court');
 expect(rows.map(row=>row.id)).toEqual(['high','low']);
});
test('equal saves and reviews use query relevance before stable identifier order',async()=>{
 const rows=await load([book('a','Writer','Court of Stars'),book('z','Writer','Court')],{}, {a:{usersCount:1000,reviewsCount:50,rating:5},z:{usersCount:1000,reviewsCount:50,rating:3}}).searchNovoriBooks('court');
 expect(rows.map(row=>row.id)).toEqual(['z','a']);
});
test('author popularity uses the same save/review ordering and stable IDs',()=>{
 const api=load([]);
 const rows=[{book:book('ratings','Writer'),usersCount:10,reviewsCount:999,ratingsCount:999999,rating:5},{book:book('reviews','Writer'),usersCount:100,reviewsCount:50,ratingsCount:1,rating:3},{book:book('saves','Writer'),usersCount:200,reviewsCount:1,ratingsCount:1,rating:2}];
 expect(rows.sort(api.compareAuthorBookPopularity).map(row=>row.book.id)).toEqual(['saves','reviews','ratings']);
});
test('Hardcover review counts are attached to search results without treating rating counts as reviews',async()=>{
 const rows=await load([book('a','Writer','Court'),book('b','Writer','Court of Stars')],{}, {a:{usersCount:100,reviewsCount:1234,ratingsCount:99999,rating:4},b:{usersCount:10,reviewsCount:0,rating:3}}).searchNovoriBooks('court');
 expect(rows[0].novoriWork.hardcoverReviewsCount).toBe(1234);
 expect(rows[1].novoriWork.hardcoverReviewsCount).toBe(0);
});

test.each(['Dungeon Crawler Carl','The Hunger Games','1984','The Hobbit'])('equally ranked coverless lookalikes follow usable editions: %s',async title=>{
 const weak=book('a_missing','Wrong Writer',title);weak.volumeInfo.imageLinks=undefined;
 const good=book('z_correct','Original Writer',title);
 const rows=await load([weak,good]).searchNovoriBooks(title);
 expect(rows.map(row=>row.id)).toEqual(['z_correct','a_missing']);
 expect(rows[0].novoriWork.googleBookIds).toEqual(['z_correct']);
});
test('a single Hunger Games result receives the actual stars and rating count and is reused from cache',async()=>{
 const api=load([book('hg','Suzanne Collins','The Hunger Games')],{}, {hg:{usersCount:10000,ratingsCount:7123,reviewsCount:321,rating:4.2}});
 const first=await api.searchNovoriBooks('the hunger games');
 expect(first[0].novoriWork).toMatchObject({hardcoverRating:4.2,hardcoverRatingsCount:7123});
 const again=await api.searchNovoriBooks('THE HUNGER GAMES');
 expect(again[0].novoriWork.hardcoverRatingsCount).toBe(7123);
 expect(api.popularityCalls).toHaveLength(1);
});
test('usable-cover tie breaking never outranks a more popular matched work',async()=>{
 const popular=book('a_popular','Author One','A Novel');popular.volumeInfo.imageLinks=undefined;
 const pictured=book('z_pictured','Author Two','A Novel');
 const rows=await load([popular,pictured],{}, {a_popular:{usersCount:1000,reviewsCount:20,rating:4},z_pictured:{usersCount:2,reviewsCount:1,rating:5}}).searchNovoriBooks('a novel');
 expect(rows[0].id).toBe('a_popular');
});

test('author catalogs share normalized search results, Hardcover stats and work covers without a second popularity call',async()=>{
 const print={...book('author_book','Writer, Jane','A Novel'),source:{provider:'isbndb'},novoriEdition:{binding:'Paperback'}};
 const audio={...book('audio_book','Jane Writer','A Novel'),source:{provider:'isbndb'},novoriEdition:{binding:'Audio CD'}};
 const foreign={...book('wrong_author','Other Writer','A Novel')};
 const api=load([print,audio,foreign],{}, {author_book:{usersCount:1000,rating:4.2,ratingsCount:7000,reviewsCount:200}});
 const rows=await api.searchAuthorBooks('Jane Writer');
 expect(rows.map(row=>row.book.id)).toEqual(['author_book']);
 expect(rows[0]).toMatchObject({usersCount:1000,rating:4.2,ratingsCount:7000});
 expect(rows[0].book.novoriWork).toMatchObject({hardcoverRating:4.2,hardcoverRatingsCount:7000,hardcoverUsersCount:1000});
 expect(api.searchCalls).toEqual(['inauthor:"Jane Writer"']);expect(api.popularityCalls).toHaveLength(1);
 await api.searchAuthorBooks('Jane Writer');expect(api.searchCalls).toHaveLength(1);expect(api.popularityCalls).toHaveLength(1);
});
test('barcode and typed ISBN searches share the same enriched exact edition and reject unrelated hits',async()=>{
 const exact=book('exact','Jane Writer','A Novel');exact.volumeInfo.industryIdentifiers=[{type:'ISBN_13',identifier:'9780439023481'}];
 const wrong=book('wrong','Jane Writer','A Novel');wrong.volumeInfo.industryIdentifiers=[{type:'ISBN_13',identifier:'9780439023498'}];
 const api=load([wrong,exact],{}, {exact:{usersCount:1000,rating:4.1,ratingsCount:5000,reviewsCount:50}});
 const scan=await api.searchNovoriBookByIsbn('9780439023481');
 expect(scan.id).toBe('exact');expect(scan.novoriWork.hardcoverRatingsCount).toBe(5000);
 const typed=await api.searchNovoriBooks('9780439023481');expect(typed.map(row=>row.id)).toEqual(['exact']);
 expect(api.searchCalls).toHaveLength(1);expect(api.popularityCalls).toHaveLength(1);
 expect((await api.searchNovoriBookByIsbn('0439023483')).id).toBe('exact');
 expect(api.searchCalls).toHaveLength(1);
 expect(await api.searchNovoriBookByIsbn('invalid')).toBeNull();
});
test('available ratings are requested for every retained result rather than only the ordinary-product tier',async()=>{
 const journal=book('journal','Jane Writer','A Novel Companion Journal');
 const api=load([journal],{}, {journal:{usersCount:5,rating:3.5,ratingsCount:12,reviewsCount:1}});
 const rows=await api.searchNovoriBooks('a novel companion journal');
 expect(rows[0].novoriWork.hardcoverRatingsCount).toBe(12);
 expect(api.popularityCalls[0].books[0].googleBookId).toBe('journal');
});

test('failed rating enrichment does not cache an incomplete completed search', async()=>{
 const api=load([book('available','Jane Writer','Available Book')],{},new Error('offline'));
 expect((await api.searchNovoriBooks('Available Book'))).toHaveLength(1);
 expect((await api.searchNovoriBooks('Available Book'))).toHaveLength(1);
 expect(api.popularityCalls).toHaveLength(2);
});

test('a fixed ISBN can show its cover before deferred ratings, and an identical search coalesces',async()=>{
 let finish;const stats=new Promise(resolve=>{finish=resolve;});
 const isbn='9780439023481';
 const original=book('original','Jane Writer','The Book');
 original.volumeInfo.industryIdentifiers=[{type:'ISBN_13',identifier:isbn}];
 const api=load([original],{},()=>stats);
 const progress=jest.fn(),late=jest.fn();
 let complete=false;
 const a=api.searchNovoriBooks(isbn,0,{onProgress:progress}).then(rows=>{complete=true;return rows;});
 for(let i=0;i<100&&!progress.mock.calls.length;i++)await Promise.resolve();
 expect(progress).toHaveBeenCalledTimes(1);expect(complete).toBe(false);
 const cover=api.getNovoriSearchBookCover(progress.mock.calls[0][0][0]);
 const b=api.searchNovoriBooks(isbn,0,{onProgress:late});
 expect(late).toHaveBeenCalledTimes(1);
 finish({original:{usersCount:200,rating:4.5,ratingsCount:100,reviewsCount:20}});
 const [rows,other]=await Promise.all([a,b]);
 expect(rows[0].novoriWork.hardcoverRatingsCount).toBe(100);
 expect(other).toEqual(rows);expect(api.getNovoriSearchBookCover(rows[0])).toBe(cover);
 expect(api.popularityCalls).toHaveLength(1);
 expect((await api.searchNovoriBooks(isbn))[0].novoriWork.hardcoverRatingsCount).toBe(100);
 expect(api.popularityCalls).toHaveLength(1);
});

test('uploaded Lion catalog records retain publisher artwork through the shared search representative selection',async()=>{
 const records=require('./fixtures/lion-artwork-diagnostic.json');
 const items=records.filter(r=>r.provider==='isbndb').map(r=>({id:r.book_id,source:{provider:r.provider,isbn13:r.isbn},novoriEdition:{format:r.format},volumeInfo:{title:r.title,authors:r.authors,language:r.language,imageLinks:r.images,industryIdentifiers:[{type:'ISBN_13',identifier:r.isbn}]}}));
 const api=load(items);
 const results=await api.searchNovoriBooks('In a Pit with a Lion on a Snowy Day');
 expect(results.length).toBeGreaterThan(0);
 expect(results[0].volumeInfo.authors).toContain('Mark Batterson');
 expect(api.getNovoriSearchBookCover(results[0])).toMatch(/^https:\/\/images\.isbndb\.com\//);
});

test('single books beat popular collections after search verifies their identities',async()=>{
 const novel=book('single','Alex Author','The Far Shore');
 const set=book('bundle','Alex Author','The Far Shore: Books 1–3');
 const api=load([set,novel],{},{bundle:{usersCount:15000,rating:5},single:{usersCount:20,rating:4}});
 const early=[];
 const rows=await api.searchNovoriBooks('The Far Shore',0,{onProgress:results=>early.push(results.map(row=>row.id))});
 expect(rows[0].id).toBe('single');
 expect(early[0][0]).toBe('single');
 expect(api.prioritizeBookSearchProducts([set,novel],'The Far Shore').map(row=>row.id)).toEqual(['single','bundle']);
 expect(api.prioritizeBookSearchProducts([novel,set],'The Far Shore box set').map(row=>row.id)).toEqual(['bundle','single']);
});

test.each(['Onyx Stomr','Onyx Strm','Cort of Thorns and Roses','Court of Thorns and Rzxx'])('recovers a title with one misspelled word: %s',async query=>{
 const short=query.startsWith('Onyx');
 const title=short?'Onyx Storm':'A Court of Thorns and Roses';
 const intended=book('right','Alex Author',title);
 const unrelated=book('other','Other Author',short?'Onyx Mystery':'A Court of Thorns and Glasses Extra');
 // The initial provider query fails to find the intended title.
 const api=load([],{onyx:[intended,unrelated],thorns:[intended],roses:[intended]});
 const rows=await api.searchNovoriBooks(query);
 expect(rows[0]?.id).toBe('right');
 expect(api.searchCalls.length).toBeLessThanOrEqual(3);
});

test('author cards and Discover both merge a verified series label into the same plain-title work', async () => {
 const author = 'Brandon Sanderson';
 const plain = book('original', author, 'The Well of Ascension');
 const alias = book('alias', author, 'The Well of Ascension Book Two of Mistborn');
 const counts = {hardcoverBookId: 32, usersCount: 8400, rating: 4.42, ratingsCount: 3500, reviewsCount: 140,
   work:{title:'The Well of Ascension',isbns:[]}};
 const api = load([alias, plain], {}, {original:counts, alias:counts});

 const rows = await api.searchAuthorBooks(author);
 expect(rows).toHaveLength(1);
 expect(rows[0]).toMatchObject({book:{id:'original',volumeInfo:{title:'The Well of Ascension'}},rating:4.42,ratingsCount:3500,reviewsCount:140});
 expect(rows[0].book.novoriWork.googleBookIds.sort()).toEqual(['alias','original']);
 expect(api.popularityCalls).toHaveLength(1);
 expect(api.popularityCalls[0].books.map(row=>row.title)).toEqual(['The Well of Ascension','The Well of Ascension']);
 expect((await api.searchNovoriBooks('The Well of Ascension')).map(book=>book.id)).toEqual(['original']);
 expect(api.popularityCalls[1].books.every(row=>row.title==='The Well of Ascension')).toBe(true);
});

test('author cards use a clean verified title even when the catalog only returned the labeled edition', async () => {
 const author = 'Brandon Sanderson';
 const alias = book('alias', author, 'The Well of Ascension: Book Two of Mistborn');
 const api = load([alias], {}, {alias:{hardcoverBookId:32,usersCount:8400,rating:4.42,ratingsCount:3500,reviewsCount:140}});
 const [row] = await api.searchAuthorBooks(author);
 expect(row).toMatchObject({book:{id:'alias',volumeInfo:{title:'The Well of Ascension'}},rating:4.42,ratingsCount:3500,reviewsCount:140});
 expect(api.popularityCalls[0].books[0].title).toBe('The Well of Ascension');
});

test('author cards omit unverified ratings and preserve genuine subtitles and adaptations', async () => {
 const author = 'Jane Writer';
 const unverified = book('unverified', author, 'Second Moon (Book Two of Silver Sky)');
 const genuine = book('genuine', author, 'Stars: A History of Light');
 const graphic = book('graphic', author, 'Starfall Graphic Novel: Book Two of Silver Sky');
 const api = load([unverified,genuine,graphic], {}, {
   genuine:{hardcoverBookId:12,usersCount:10,rating:4,reviewsCount:0},
   graphic:{hardcoverBookId:13,usersCount:7,rating:3},
 });
 const rows = await api.searchAuthorBooks(author);
 expect(rows.find(row=>row.book.id==='unverified')).toMatchObject({
   book:{volumeInfo:{title:'Second Moon'}},rating:null,reviewsCount:null,ratingsCount:null,
 });
 expect(rows.find(row=>row.book.id==='genuine')).toMatchObject({book:{volumeInfo:{title:genuine.volumeInfo.title}}, reviewsCount:0});
 expect(rows.find(row=>row.book.id==='graphic')?.book.volumeInfo.title).toBe(graphic.volumeInfo.title);
});

test('author search verifies the published nested series label using the existing rating batch', async () => {
 const author = 'Brandon Sanderson';
 const alias = book('alias', author, 'The Well of Ascension: Book Two of Mistborn (Mistborn (2))');
 alias.volumeInfo.industryIdentifiers = [{type:'ISBN_13',identifier:'9781250318572'}];
 const counts = {hardcoverBookId: 32, usersCount: 8400, rating: 4.42, ratingsCount: 3500, reviewsCount: 140};
 const api = load([alias], {}, () => {
   const request = api.popularityCalls.at(-1).books[0];
   return request.title === 'The Well of Ascension' && request.seriesLabelAlias ? {alias:counts} : {};
 });
 const [result] = await api.searchAuthorBooks(author);
 expect(result).toMatchObject({
   book:{id:'alias',volumeInfo:{title:'The Well of Ascension'}},
   rating:4.42,ratingsCount:3500,reviewsCount:140,
 });
 expect(api.popularityCalls).toHaveLength(1);
 expect(api.popularityCalls[0].books[0]).toMatchObject({isbns:['9781250318572'],seriesLabelAlias:true});

 await api.searchNovoriBooks('The Well of Ascension');
 expect(api.popularityCalls[1].books[0]).toMatchObject({title:'The Well of Ascension',seriesLabelAlias:true,resolveWork:true});
});

test('author name in Discover and pickers resolves to the verified series edition, with the same card as the author page', async () => {
 const author = 'Brandon Sanderson';
 const title = 'The Well of Ascension';
 const alias = book('printing', author, title + ': Book Two of Mistborn (Mistborn (2))');
 const canonical = book('series-edition', author, title);
 alias.volumeInfo.industryIdentifiers = [{type:'ISBN_13', identifier:'9781250318572'}];
 canonical.volumeInfo.industryIdentifiers = [{type:'ISBN_13', identifier:'9781250868299'}];
 const ratings = {hardcoverBookId:204, usersCount:8300, rating:4.39, ratingsCount:3512, reviewsCount:73,
   work:{title, isbns:['9781250868299','9781250318572'],
    series:{id:51,name:'The Original Trilogy',position:2},resolvedSeriesEdition:true}};
 const api = load([alias], {}, {printing:ratings}, {printing:canonical});

 const [typed] = await api.searchNovoriBooks(author);
 const [authorPage] = await api.searchAuthorBooks(author);
 const fromPicker = await api.searchNovoriBooks(author.toUpperCase());
 expect(typed).toEqual(authorPage.book);
 expect(fromPicker).toEqual([typed]);
 expect(typed).toMatchObject({id:'series-edition',volumeInfo:{title},novoriWork:{
   hardcoverBookId:204, hardcoverRating:4.39, hardcoverRatingsCount:3512, hardcoverReviewsCount:73,
 }});
 expect(api.getNovoriSearchBookIsbn(typed)).toBe('9781250868299');
 expect(api.coverCalls).toEqual([['series-edition'],['series-edition']]);
 expect(api.popularityCalls).toHaveLength(2);
 expect(api.popularityCalls[0]).toEqual(api.popularityCalls[1]);

 const titleSearch = await api.searchNovoriBooks(title);
 expect(titleSearch).toEqual([typed]);
 expect(typed.novoriWork).toMatchObject({resolvedSeriesEdition:true,series:{id:51,bookId:204,position:2}});
 expect(api.popularityCalls[2]).toEqual(api.popularityCalls[1]);
});

test('author search keeps its mode and reconciles late verified editions across more than fifty works', async () => {
 const author = 'Jane Writer';
 const alias = book('alias', author, 'The Narrow Gate Book Two of Westbridge');
 const canonical = book('plain', author, 'The Narrow Gate');
 const first = [alias, ...Array.from({length:39}, (_,i)=>book('work'+i, author, 'A Novel of Stars '+i))];
 const second = [canonical, ...Array.from({length:18}, (_,i)=>book('work'+(i+39), author, 'A Novel of Rain '+i))];
 const all = Object.fromEntries([...first,...second].map((row,index)=>[row.id,{
  hardcoverBookId:/^(?:plain|alias)$/.test(row.id)?101:300+index,
  rating:4.1,ratingsCount:80,reviewsCount:12,usersCount:200,
 }]));
 const api = load([], {
   [author+':0']:{items:first,totalItems:59},
   [author+':40']:{items:second,totalItems:59},
 }, all);
 const one = await api.searchNovoriBooks(author);
 expect(api.hasMoreBookSearchResults(author,40)).toBe(true);
 const two = await api.searchNovoriBooks(author,40);
 const merged = api.mergeBookSearchPages(one,two,author);
 expect(merged).toHaveLength(58);
 expect(merged.find(row=>row.novoriWork.hardcoverBookId===101)).toMatchObject({id:'plain',volumeInfo:{title:'The Narrow Gate'}});
 expect(merged.find(row=>row.id==='plain').novoriWork.googleBookIds).toEqual(['alias','plain']);
 expect(api.hasMoreBookSearchResults(author,80)).toBe(false);
 expect(api.popularityCalls.map(call=>call.books.length)).toEqual([40,19]);
 expect(api.popularityCalls.every(call=>call.resolveWorks)).toBe(true);
 await api.searchNovoriBooks(author,40);
 expect(api.popularityCalls).toHaveLength(2);
});

test('a candidate with a different author, language, or ISBN cannot replace the chosen reading edition', async () => {
 const author = 'Jane Writer';
 const title = 'A Very Narrow Gate';
 const alias = book('printing', author, title + ': Book Two of Westbridge');
 alias.volumeInfo.industryIdentifiers = [{type:'ISBN_13',identifier:'9781250318572'}];
 const proof = {hardcoverBookId:12,usersCount:50,rating:4.7,ratingsCount:4,reviewsCount:1,
   work:{title,isbns:['9781250868299']}};
 for (const patch of [{authors:['A Different Author']},{language:'es'},{industryIdentifiers:[{type:'ISBN_13',identifier:'9781250318572'}]},
   {subtitle:'Graphic Novel'}]) {
   const wrong = book('wrong',author,title);
   wrong.volumeInfo = {...wrong.volumeInfo,industryIdentifiers:[{type:'ISBN_13',identifier:'9781250868299'}],...patch};
   const api = load([alias], {}, {printing:proof}, {printing:wrong});
   const [row] = await api.searchNovoriBooks(author);
   expect(row.id).toBe('printing');
   expect(api.getNovoriSearchBookIsbn(row)).toBe('9781250318572');
   expect(row.volumeInfo.title).toBe(title);
 }
});

test('both author entry points reject similarly named contributors and keep the same work ordering', async () => {
 const author = 'Brandon Sanderson';
 const ordinary = book('novel',author,'The Very Narrow Gate');
 const collection = book('set',author,'The Very Narrow Gate Box Set');
 const wrong = book('wrong','Brandon Other Sanderson','A Song of Shadows');
 const rows = [collection,wrong,ordinary];
 const api = load(rows, {}, {novel:{usersCount:5,rating:4},set:{usersCount:100,rating:5},wrong:{usersCount:1000,rating:5}});
 expect((await api.searchNovoriBooks(author)).map(book=>book.id)).toEqual(['novel','set']);
 expect((await api.searchAuthorBooks(author)).map(row=>row.book.id)).toEqual(['novel','set']);
 expect(api.popularityCalls.flatMap(call=>call.books.map(book=>book.googleBookId))).not.toContain('wrong');
});

test('similarly named books by the same author keep their substantive subtitles until a work is verified', async () => {
 const author = 'Jane Writer';
 const city = book('central',author,'Great City');
 const other = book('history',author,'Great City: A History of Light');
 const api = load([city,other], {}, {
  central:{hardcoverBookId:88,usersCount:20,rating:4}, history:{hardcoverBookId:89,usersCount:9,rating:3.7},
 });
 const rows = await api.searchNovoriBooks(author);
 expect(rows.map(row=>row.volumeInfo.title)).toEqual(['Great City','Great City: A History of Light']);
 expect(api.searchBookIncludesEdition(rows[0],'history')).toBe(false);
});

test('verified work aliases in a stack keep the existing draft edition selected without rewriting its ID', async () => {
 const author = 'Jane Writer';
 const alias = book('printing',author,'The Storm Gate Book Two of Westbridge');
 const plain = book('original',author,'The Storm Gate');
 const counts = {hardcoverBookId:540,rating:4.2,usersCount:10};
 const api = load([alias,plain],{}, {printing:counts,original:counts});
 const [work] = await api.searchNovoriBooks(author);
 expect(work.id).toBe('original');
 expect(api.searchBookIncludesEdition(work,'printing')).toBe(true);
 expect(api.searchBookIncludesEdition(work,'unrelated')).toBe(false);
 const direct = await api.searchNovoriBooks('The Storm Gate');
 expect(api.searchBookIncludesEdition(direct.find(row=>row.id==='original'),'printing')).toBe(false);
});

test('a labeled ISBNdb preview resolves to the verified series even when tapped before ratings settle', async () => {
 const title = 'The Well of Ascension';
 const author = 'Brandon Sanderson';
 const alias = book('printing', author, title + ': Book Two of Mistborn');
 const isbn = '9781250318572';
 alias.volumeInfo.industryIdentifiers = [{type:'ISBN_13',identifier:isbn}];
 let finish;
 const pending = new Promise(resolve => { finish = resolve; });
 const api = load([alias], {}, request => request.resolveWorks ? pending : {});
 const preview = jest.fn();
 const result = api.searchNovoriBooks(title, 0, { onProgress:preview });
 for (let tick=0; tick<80 && !api.popularityCalls.length; tick++) await Promise.resolve();
 expect(api.popularityCalls).toHaveLength(1);
 expect(preview).toHaveBeenCalledTimes(1);
 const [previewBook] = preview.mock.calls[0][0];
 expect(previewBook.novoriSearch).toMatchObject({pendingKey:expect.any(String), verifySeries:true});
 let opened = false;
 const selection = api.resolvePendingSearchBook(previewBook).then(book => { opened = true; return book; });
 await Promise.resolve();
 expect(opened).toBe(false);
 finish({ printing:{hardcoverBookId:204,usersCount:8300,rating:4.39,ratingsCount:3512,
   work:{title,isbns:[],series:{id:51,name:'The Original Trilogy',position:2}}} });
 const [item] = await result;
 expect(await selection).toEqual(item);
 expect(item).toMatchObject({volumeInfo:{title},novoriWork:{hardcoverRating:4.39,
   resolvedSeriesEdition:false,series:{id:51,bookId:204,position:2}}});
 const isbnHit = await api.searchNovoriBookByIsbn(isbn);
 expect(isbnHit.id).toBe('printing');
 expect(isbnHit.novoriWork.series).toBeUndefined();
 expect(api.popularityCalls[1]).not.toHaveProperty('resolveWorks');
});

test('ordinary title search paints results before both slow covers and ratings', async () => {
 let finishRatings, finishCovers;
 const ratings = new Promise(resolve => { finishRatings = resolve; });
 const covers = new Promise(resolve => { finishCovers = resolve; });
 const title = 'Days of Quiet';
 const api = load([book('ordinary','Jane Writer',title)], {}, () => ratings, {}, covers);
 const preview = jest.fn();
 let complete = false;
 const search = api.searchNovoriBooks(title, 0, {onProgress:preview}).then(rows => { complete = true; return rows; });
 for (let tick=0; tick<80 && !preview.mock.calls.length; tick++) await Promise.resolve();
 expect(preview).toHaveBeenCalledTimes(1);
 expect(preview.mock.calls[0][0][0]).toMatchObject({id:'ordinary',volumeInfo:{title},novoriSearch:{pendingKey:expect.any(String)}});
 expect(api.coverCalls).toEqual([['ordinary']]);
 expect(api.popularityCalls).toHaveLength(1);
 expect(complete).toBe(false);
 finishCovers({data:{ok:true,data:{covers:{}}}});
 finishRatings({ordinary:{rating:4.2,ratingsCount:60,usersCount:75}});
 expect((await search)[0]).toMatchObject({id:'ordinary',novoriWork:{hardcoverRating:4.2}});
});

test('ratings failure releases an ordinary preview without requesting another search', async () => {
 const title = 'Days of Quiet';
 const api = load([book('ordinary','Jane Writer',title)], {}, new Error('temporarily unavailable'));
 let opened;
 const [result] = await api.searchNovoriBooks(title, 0, {onProgress:rows => {
   opened = api.resolvePendingSearchBook(rows[0]);
 }});
 expect(await opened).toEqual(result);
 expect(result.novoriSearch).toBeUndefined();
 expect(api.popularityCalls).toHaveLength(1);
});

test('an early tap can open its verified result while another edition waits for artwork', async () => {
 const author = 'Brandon Sanderson';
 const title = 'The Well of Ascension';
 const ready = book('ready', author, 'A World of Light');
 const alias = book('printing', author, title + ': Book Two of Mistborn');
 const verified = book('series-edition', author, title);
 verified.volumeInfo.industryIdentifiers = [{type:'ISBN_13', identifier:'9781250868299'}];
 let finishCovers;
 const delayedCover = new Promise(resolve => { finishCovers = resolve; });
 const emptyCover = {data:{ok:true,data:{covers:{}}}};
 const api = load([ready, alias], {}, {
   printing: {hardcoverBookId:204, usersCount:8300, work:{
     title, isbns:['9781250868299'], series:{id:51,name:'The Original Trilogy',position:2}, resolvedSeriesEdition:true,
   }},
 }, {printing:verified}, ({volumeIds}) => volumeIds.includes('series-edition') ? delayedCover : emptyCover);
 let readyBook, alternateBook, alternateSelection;
 const search = api.searchNovoriBooks(author, 0, {onProgress: rows => {
   void api.resolvePendingSearchBook(rows.find(row => row.id === 'ready')).then(book => { readyBook = book; });
   alternateSelection = api.resolvePendingSearchBook(rows.find(row => row.id === 'printing')).then(book => { alternateBook = book; });
 }});
 try {
   for (let tick = 0; tick < 80 && !readyBook; tick++) await Promise.resolve();
   expect(api.coverCalls).toEqual([['ready'], ['series-edition']]);
   expect(readyBook?.id).toBe('ready');
   expect(alternateBook).toBeUndefined();
 } finally {
   finishCovers(emptyCover);
   await search;
 }
 await alternateSelection;
 expect(alternateBook?.id).toBe('series-edition');
});
