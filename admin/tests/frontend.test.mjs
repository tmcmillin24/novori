import {safeAdminCover} from '../../supabase/functions/_shared/admin-book-covers.mjs';
import {coverDeliveryUrl} from '../../covers-cdn/urls.cjs';
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { JSDOM } from "jsdom";
const source = await readFile(
    new URL("../src/main.js", import.meta.url),
    "utf8",
  ),
  html = await readFile(
    new URL("../public/index.html", import.meta.url),
    "utf8",
  );
const id = "10000000-0000-4000-8000-000000000001",
  reportId = "10000000-0000-4000-8000-000000000002";
async function until(fn) {
  for (let i = 0; i < 100; i++) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.fail("UI did not settle");
}
async function app({
  role = "owner",
  mfa = false,
  key = "sb_publishable_TEST",
  usage,
  queueSelection = { url: "https://images.isbndb.com/old.jpg" },
  appCovers = {},
  detailSelection = { url: "https://images.isbndb.com/old.jpg", locked: false },
  editionCover = null,
} = {}) {
  const dom = new JSDOM(html, {
      url: "https://admin.novori.link",
      runScripts: "outside-only",
    }),
    w = dom.window;
  let verified = !mfa;
  const calls = [];
  w.safeAdminCover = safeAdminCover;
  w.coverDeliveryUrl = coverDeliveryUrl;
  w.__CONFIG__ = { url: "https://oanpmuiuuwljknwvyzev.supabase.co", key };
  w.AbortSignal = AbortSignal;
  w.HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  w.HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  w.createClient = () => ({
    functions: {
      invoke: async (action, { body }) => {
        calls.push({ action, ...body });
        return { data: { ok: true, data: { details: appCovers } } };
      },
    },
    auth: {
      getSession: async () => ({
        data: { session: { access_token: "test-token" } },
      }),
      signOut: async () => ({}),
      mfa: {
        listFactors: async () => ({
          data: { totp: [{ id, status: "verified" }] },
        }),
        challengeAndVerify: async () => {
          verified = true;
          return { data: {} };
        },
      },
    },
  });
  w.fetch = async (_url, options) => {
    const p = JSON.parse(options.body);
    calls.push(p);
    let data;
    if (p.action === "session")
      data = {
        role,
        email: "owner@example.test",
        mfa_required: !verified,
        email_alerts: true,
        worker_configured: true,
      };
    else if (p.action === "overview")
      data = {
        pending_reports: 1,
        readers: 6,
        clubs: 1,
        posts: 1,
        auth_jobs: 0,
        pending_alerts: 0,
        worker: null,
      };
    else if (p.action === "reports")
      data = {
        rows: [
          {
            id: reportId,
            target_type: "comment",
            reason: "harassment",
            status: "pending",
            created_at: new Date().toISOString(),
          },
        ],
        total: 1,
      };
    else if (p.action === "book_reports") data = { rows: [{ work_id: id, title: 'House of Sky and Breath', authors: ['Sarah J. Maas'], book_id:'nv_9781408884430', report_count: 3, pending_count: 3, wrong_cover_count: 1, blurry_cover_count: 2, missing_cover_count:0, status:'pending', revision:'book-revision', updated_at:'2026-10-16T00:00:00Z', reported_cover_url:'https://images.isbndb.com/reported.jpg', selection:queueSelection }], total:1 };
    else if (['book_cover_options','find_book_covers'].includes(p.action)) data={work_id:id,revision:'cover-revision',selection:detailSelection,editions:[{provider_book_id:'nv_9781408884430',metadata:{volumeInfo:{title:'House of Sky and Breath',authors:['Sarah J. Maas'],description:'Catalog synopsis for desktop preview.',pageCount:768,imageLinks:{thumbnail:editionCover}}}}],options:[{url:'https://images.isbndb.com/new.jpg',title:'House of Sky and Breath',authors:['Sarah J. Maas'],provider:'isbndb',isbn:'9781526625472'}],history:[],warnings:[],reports_total:2,reports:[{id,cover_url:'https://images.isbndb.com/reported.jpg',reason:'blurry_cover',updated_at:'2026-11-01T12:00:00Z',reporter:{id,username:'first_reader',display_name:'First Reader'}},{id:reportId,cover_url:null,reason:'missing_cover',reporter:{id:reportId,username:'second_reader'}}]};
    else if (p.action === "reader_detail") data={reader:{id:p.id,username:'first_reader'},account:{},jobs:[],history:[]};
    else if (p.action === "report_detail")
      data = {
        report: {
          id: reportId,
          target_type: "comment",
          target_id: id,
          reason: "harassment",
          status: "pending",
          updated_at: new Date().toISOString(),
        },
        content: { body: '<img src=x onerror="alert(1)">' },
        reader: { id, username: "reader" },
        restriction: null,
        parent: { body: "Post context" },
        thread: [],
        history: [],
      };
    else if(p.action==='screenings') data={rows:[{id:reportId,surface:'posts',state:'pending',priority_rank:3,categories:{'sexual/minors':true},created_at:new Date().toISOString()}],total:1};
    else if(p.action==='screening_detail') data={item:{id:reportId,surface:'posts',state:'pending',content:[{body:'<script>flagged text</script>'}],updated_at:'2026-10-05T00:00:00Z'},image:null};
    else if (p.action === "usage") data = usage;
    else data = { completed: true };
    return { ok: true, status: 200, json: async () => ({ data }) };
  };
  w.eval(
    source
      .replace(/^import .*;\n/gm, "")
      .replace(/\b__CONFIG__\b/g, "window.__CONFIG__"),
  );
  return { dom, w, calls };
}
const click = (w, text) => {
  const b = [...w.document.querySelectorAll("button")].find(
    (n) => n.textContent === text,
  );
  assert.ok(b, `Missing button: ${text}`);
  b.click();
};
test("unconfigured deployment cannot sign in or fetch admin data", async () => {
  const { w, dom, calls } = await app({ key: "" });
  await until(() =>
    w.document.body.textContent.includes("configuration has not"),
  );
  assert.equal(calls.length, 0);
  assert.equal(w.document.querySelector("input"), null);
  dom.window.close();
});
test("MFA gate renders code input before any report or overview request", async () => {
  const { w, dom, calls } = await app({ mfa: true });
  await until(() => w.document.body.textContent.includes("Verify it’s you"));
  assert.deepEqual(
    calls.map((x) => x.action),
    ["session"],
  );
  const input = w.document.querySelector("input");
  input.value = "123456";
  input.form.dispatchEvent(new w.Event("submit", { cancelable: true }));
  await until(() => w.document.querySelector("nav"));
  assert.ok(calls.some((x) => x.action === "overview"));
  dom.window.close();
});
test("owner can inspect reported text without interpreting HTML and record a decision", async () => {
  const { w, dom, calls } = await app();
  await until(() => w.document.querySelector("nav"));
  click(w, "Reports");
  await until(() => w.document.querySelector(".list button"));
  w.document.querySelector(".list button").click();
  await until(
    () =>
      w.document.body.textContent.includes("Reported content") ||
      w.document.querySelector(".error"),
  );
  assert.equal(w.document.querySelector(".error")?.textContent, undefined);
  assert.ok(
    w.document.body.textContent.includes('<img src=x onerror="alert(1)">'),
  );
  assert.equal(w.document.querySelector("img[onerror]"), null);
  click(w, "Warn reader");
  assert.ok(w.document.querySelector("dialog").open);
  const reason = w.document.querySelector("dialog textarea");
  reason.value = "Please follow community rules.";
  reason.form.dispatchEvent(new w.Event("submit", { cancelable: true }));
  await until(() => calls.some((x) => x.action === "warn_reader"));
  const action = calls.find((x) => x.action === "warn_reader");
  assert.equal(action.target_type, "report");
  assert.equal(action.target_id, reportId);
  assert.ok(action.request_id);
  assert.ok(action.expected_updated_at);
  assert.equal(action.reason, "Please follow community rules.");
  dom.window.close();
});
test("support sees report context without moderation buttons", async () => {
  const { w, dom } = await app({ role: "support" });
  await until(() => w.document.querySelector("nav"));
  click(w, "Reports");
  await until(() => w.document.querySelector(".list button"));
  w.document.querySelector(".list button").click();
  await until(
    () =>
      w.document.body.textContent.includes("Reported content") ||
      w.document.querySelector(".error"),
  );
  assert.equal(w.document.querySelector(".error")?.textContent, undefined);
  assert.equal(
    [...w.document.querySelectorAll("button")].some(
      (b) => b.textContent === "Ban reader",
    ),
    false,
  );
  assert.ok(w.document.body.textContent.includes("support role"));
  dom.window.close();
});

test("API trackers show all three providers and all three periods", async () => {
  const { w, dom } = await app({
    usage: {
      note: "Recorded attempts, not billing",
      refreshed_at: "2026-10-05T03:00:00Z",
      summary: {
        google_books: {
          today: 2,
          days7: 20,
          days30: 200,
          first_recorded_day: "2026-09-29",
        },
        hardcover: {
          today: 3,
          days7: 30,
          days30: 300,
          ready: true,
          tracking: { enabled_at: "2026-10-05T03:00:00Z" },
        },
      },
      rows: [],
      cache: { rows: [], total: 0, sample_size: 0 },
    },
  });
  await until(() => w.document.querySelector("nav"));
  click(w, "API & cache");
  await until(() =>
    w.document.body.textContent.includes("Earliest recorded day"),
  );
  const cards = [...w.document.querySelectorAll(".card")];
  assert.equal(cards.length, 3);
  assert.match(cards[0].textContent, /Google Books/);
  assert.match(cards[1].textContent, /Hardcover/);
  assert.match(cards[2].textContent, /ISBNdb/);
  assert.match(cards[2].textContent, /Tracker setup required/);
  assert.deepEqual(
    [...cards[0].querySelectorAll("strong")].map((n) => n.textContent),
    ["2", "20", "200"],
  );
  assert.deepEqual(
    [...cards[1].querySelectorAll("strong")].map((n) => n.textContent),
    ["3", "30", "300"],
  );
  assert.match(cards[0].textContent, /Earlier history may be incomplete/);
  dom.window.close();
});

test("ISBNdb totals and deployed routing configuration render from the backend snapshot", async () => {
  const { w, dom } = await app({
    usage: {
      note: "Recorded attempts",
      refreshed_at: "2026-10-05T16:00:00Z",
      configuration: {
        book_provider: "isbndb",
        isbndb_key_configured: true,
        audit_version: "2026-10-05-api-audit-v1",
      },
      utc_window: {
        start: "2026-10-05T00:00:00Z",
        end: "2026-10-06T00:00:00Z",
      },
      summary: {
        google_books: { today: 0, days7: 2, days30: 5 },
        hardcover: { today: 144, days7: 144, days30: 144, ready: true },
        isbndb: {
          today: 81,
          days7: 90,
          days30: 90,
          ready: true,
          daily_safety_limit: 4500,
        },
      },
      rows: [],
      cache: {
        rows: [
          {
            provider: "hardcover_series",
            request_key: "publication:v1:a::b",
            hit_count: 0,
          },
        ],
        total: 1,
        sample_size: 1,
      },
    },
  });
  await until(() => w.document.querySelector("nav"));
  click(w, "API & cache");
  await until(() => w.document.body.textContent.includes("Backend version"));
  const isbn = [...w.document.querySelectorAll(".card")].find((card) =>
    card.textContent.includes("ISBNdb"),
  );
  assert.deepEqual(
    [...isbn.querySelectorAll("strong")].map((n) => n.textContent),
    ["81", "90", "90"],
  );
  assert.match(w.document.body.textContent, /Configured book provider: isbndb/);
  assert.match(w.document.body.textContent, /2026-10-05T00:00:00Z/);
  assert.match(w.document.body.textContent, /Derived publication date/);
  assert.match(w.document.body.textContent, /not API requests/);
  dom.window.close();
});

test('flagged submissions reset status, render text safely, validate reasons and record approval',async()=>{
 const {w,dom,calls}=await app();await until(()=>w.document.querySelector('nav'));
 click(w,'Flagged submissions');await until(()=>w.document.querySelector('.list button'));
 assert.equal(calls.find(c=>c.action==='screenings').status,'pending');assert.match(w.document.querySelector('.list').textContent,/Urgent/);
 w.document.querySelector('.list button').click();await until(()=>w.document.querySelector('dialog textarea'));
 assert.equal(w.document.querySelector('dialog script'),null);assert.match(w.document.querySelector('dialog').textContent,/<script>flagged/);
 click(w,'Approve resubmission');await until(()=>w.document.querySelector('dialog .error'));assert.equal(calls.some(c=>c.action==='review_screening'),false);
 w.document.querySelector('dialog textarea').value='Reviewed literary context';click(w,'Approve resubmission');await until(()=>calls.some(c=>c.action==='review_screening'));
 const request=calls.find(c=>c.action==='review_screening');assert.equal(request.decision,'approved');assert.equal(request.reason,'Reviewed literary context');assert.equal(request.expected_updated_at,'2026-10-05T00:00:00Z');assert.ok(request.request_id);
 dom.window.close();
});
test('support can inspect flags but cannot approve or reject them',async()=>{
 const {w,dom}=await app({role:'support'});await until(()=>w.document.querySelector('nav'));click(w,'Flagged submissions');await until(()=>w.document.querySelector('.list button'));w.document.querySelector('.list button').click();await until(()=>w.document.querySelector('dialog pre'));assert.doesNotMatch(w.document.querySelector('dialog').textContent,/Approve resubmission/);dom.window.close();
});

test('artwork queue shows both covers and opens review with resolution controls',async()=>{
 const {w,dom,calls}=await app();await until(()=>w.document.querySelector('nav'));
 click(w,'Book artwork');await until(()=>w.document.querySelector('.artwork-queue-row'));
 const row=w.document.querySelector('.artwork-queue-row');
 assert.equal(w.document.querySelectorAll('.artwork-queue-row').length,1);
 assert.match(row.textContent,/House of Sky and Breath/);
 assert.match(row.textContent,/1 wrong · 2 blurry/);
 assert.deepEqual([...row.querySelectorAll('img')].map(img=>img.src),['https://images.isbndb.com/reported.jpg','https://images.isbndb.com/old.jpg']);
 click(w,'Review');
 await until(()=>w.document.querySelector('.cover-comparison'));
 click(w,'Mark resolved');
 assert.equal(w.document.querySelector('dialog textarea'),null);
 assert.equal(calls.some(call=>call.action==='book-cover-selection'),false);
 w.document.querySelector('dialog form').dispatchEvent(new w.Event('submit',{cancelable:true}));
 await until(()=>calls.some(call=>call.action==='review_book_artwork'));
 const call=calls.find(call=>call.action==='review_book_artwork');
 assert.equal(call.target_id,id);assert.equal(call.expected_updated_at,'book-revision');assert.equal(call.payload.decision,'resolved');
 assert.match(call.reason,/marked artwork reports resolved/);
 dom.window.close();
});
test('clicking the reporter count opens individual profiles and compares each submitted image',async()=>{
 const {w,dom,calls}=await app();await until(()=>w.document.querySelector('nav'));
 click(w,'Book artwork');await until(()=>w.document.querySelector('.artwork-queue-row'));
 click(w,'3 reporters');await until(()=>w.document.querySelector('.reporter-list'));
 const list=w.document.querySelector('.reporter-list');assert.equal(list.open,true);
 assert.match(list.textContent,/First Reader · @first_reader/);
 assert.match(list.textContent,/@second_reader/);
 [...list.querySelectorAll('button')].filter(b=>b.textContent==='Compare report')[1].click();
 const reported=w.document.querySelector('.cover-comparison-card');
 assert.equal(reported.querySelector('img'),null);
 assert.match(reported.textContent,/No image submitted/);
 assert.match(reported.textContent,/Missing cover · @second_reader/);
 click(w,'First Reader · @first_reader');await until(()=>calls.some(call=>call.action==='reader_detail'));
 await until(()=>w.document.body.textContent.includes('Account support'));
 click(w,'← Book review');await until(()=>w.document.querySelector('.reporter-list'));
 assert.equal(w.document.querySelector('.reporter-list').open,true);
 dom.window.close();
});
test('support sees the artwork comparison without reporter identities or edits',async()=>{
 const {w,dom,calls}=await app({role:'support'});await until(()=>w.document.querySelector('nav'));
 click(w,'Book artwork');await until(()=>w.document.querySelector('.artwork-queue-row'));
 assert.equal(w.document.querySelectorAll('.artwork-queue-row img').length,2);
 for(const label of ['Mark resolved','Review','3 reporters','Find a book']) {
  assert.equal([...w.document.querySelectorAll('button')].some(b=>b.textContent===label),false);
 }
 assert.equal(calls.some(call=>call.action==='book_artwork_reporters'||call.action==='book_cover_options'),false);
 dom.window.close();
});

test('book report picker previews options and requires confirmation before replacing artwork',async()=>{
 const {w,dom,calls}=await app();await until(()=>w.document.querySelector('nav'));
 click(w,'Book artwork');await until(()=>w.document.querySelector('.artwork-queue-row'));
 click(w,'Review');await until(()=>w.document.querySelector('.cover-option'));
 assert.equal(calls.some(call=>call.action==='find_book_covers'),false);
 const comparison=w.document.querySelector('.cover-comparison');assert.match(comparison.textContent,/Reported cover/);assert.match(comparison.textContent,/Current catalog cover/);
 assert.equal(comparison.querySelector('img').src,'https://images.isbndb.com/reported.jpg');
 assert.equal(comparison.querySelectorAll('img')[1].src,'https://images.isbndb.com/old.jpg');
 const option=w.document.querySelector('.cover-option');
 assert.match(option.textContent,/Sarah J\. Maas/);
 assert.doesNotMatch(option.textContent,/9781526625472|isbndb/i);
 const image=option.querySelector('img'),use=option.querySelector('button');
 assert.equal(use.disabled,true);image.dispatchEvent(new w.Event('error'));assert.equal(use.disabled,true);image.dispatchEvent(new w.Event('load'));assert.equal(use.disabled,false);
 use.click();assert.equal(calls.some(call=>call.action==='set_book_cover'),false);
 assert.equal(w.document.querySelector('dialog img').src,'https://images.isbndb.com/new.jpg');
 assert.equal(w.document.querySelector('dialog textarea'),null);
 w.document.querySelector('dialog form').dispatchEvent(new w.Event('submit',{cancelable:true}));await until(()=>calls.some(call=>call.action==='set_book_cover'));
 const saved=calls.find(call=>call.action==='set_book_cover');assert.equal(saved.target_id,id);assert.equal(saved.expected_updated_at,'cover-revision');assert.equal(saved.payload.url,'https://images.isbndb.com/new.jpg');
 dom.window.close();
});
test('manual preview rejects unsafe URLs without a write or provider lookup',async()=>{
 const {w,dom,calls}=await app();await until(()=>w.document.querySelector('nav'));click(w,'Book artwork');await until(()=>w.document.querySelector('.artwork-queue-row'));
 click(w,'Review');await until(()=>w.document.querySelector('.cover-option'));
 const input=w.document.querySelector('input[type=url]');input.value='https://evil.test/a';input.form.dispatchEvent(new w.Event('submit',{cancelable:true}));
 assert.match(input.form.textContent,/stable HTTPS/);assert.equal(calls.some(call=>['set_book_cover','find_book_covers'].includes(call.action)),false);
 dom.window.close();
});

test('Hardcover previews and full images use Novori while saved overrides retain the provider URL', async () => {
  const original = 'https://assets.hardcover.app/edition/30438817/content.jpeg';
  const delivery = 'https://covers.novori.link/hardcover/edition/30438817/content.jpeg';
  const { w, dom, calls } = await app({ queueSelection: { url: original }, detailSelection: { url: original } });
  await until(() => w.document.querySelector('nav'));
  click(w, 'Book artwork');
  await until(() => w.document.querySelector('.artwork-queue-row'));
  assert.equal(w.document.querySelector('img[alt="Current catalog cover"]').src, delivery);
  click(w, 'Review');
  await until(() => w.document.querySelector('.cover-comparison'));
  assert.ok([...w.document.querySelectorAll('.cover-comparison a')].some(link => link.href === delivery));
  const input = w.document.querySelector('input[type=url]');
  input.value = original;
  input.form.dispatchEvent(new w.Event('submit', { cancelable: true }));
  const option = [...w.document.querySelectorAll('.cover-option')].find(card => card.querySelector('img').src === delivery);
  assert.equal(option.querySelector('a').href, delivery);
  option.querySelector('img').dispatchEvent(new w.Event('load'));
  option.querySelector('button').click();
  assert.equal(w.document.querySelector('dialog img').src, delivery);
  w.document.querySelector('dialog form').dispatchEvent(new w.Event('submit', { cancelable: true }));
  await until(() => calls.some(call => call.action === 'set_book_cover'));
  assert.equal(calls.find(call => call.action === 'set_book_cover').payload.url, original);
  dom.window.close();
});

test('catalog comparison image can be explicitly pinned without a typed reason',async()=>{
 const {w,dom,calls}=await app();await until(()=>w.document.querySelector('nav'));click(w,'Book artwork');await until(()=>w.document.querySelector('.artwork-queue-row'));
 click(w,'Review');await until(()=>w.document.querySelectorAll('.cover-comparison-card').length===2);
 const card=w.document.querySelectorAll('.cover-comparison-card')[1];
 const use=card.querySelector('button');assert.equal(use.textContent,'Keep this cover');assert.equal(use.disabled,true);
 card.querySelector('img').dispatchEvent(new w.Event('load'));assert.equal(use.disabled,false);use.click();
 assert.equal(w.document.querySelector('dialog textarea'),null);
 assert.equal(w.document.querySelector('dialog img').src,'https://images.isbndb.com/old.jpg');
 w.document.querySelector('dialog form').dispatchEvent(new w.Event('submit',{cancelable:true}));
 await until(()=>calls.some(call=>call.action==='set_book_cover'));
 const saved=calls.find(call=>call.action==='set_book_cover');assert.equal(saved.payload.url,'https://images.isbndb.com/old.jpg');assert.equal(saved.expected_updated_at,'cover-revision');dom.window.close();
});

test('older artwork queue loads a work-matched current cover in one batch and opens a web book preview', async () => {
  const idInApp = 'nv_9781408884430';
  const url = 'https://images.isbndb.com/app-cover.jpg';
  const { w, dom, calls } = await app({ queueSelection: null, appCovers: {
    [idInApp]: { catalogWorkId: id, url },
  } });
  await until(() => w.document.querySelector('nav'));
  click(w, 'Book artwork');
  await until(() => w.document.querySelector('.artwork-queue-row img[alt="Current catalog cover"]')?.src === url);
  const reads = calls.filter(call => call.action === 'book-cover-selection');
  assert.deepEqual(reads.map(call => [...call.volumeIds]), [[idInApp]]);
  click(w, 'View book');
  await until(() => w.document.querySelector('.artwork-book-info'));
  assert.match(w.document.querySelector('dialog').textContent, /Catalog synopsis for desktop preview/);
  assert.match(w.document.querySelector('dialog').textContent, /768 pages/);
  assert.ok(w.document.querySelector('dialog').open);
  assert.equal(calls.some(call => call.action === 'find_book_covers'), false);
  dom.window.close();
});

test('a current cover from another catalog work is never used in the queue', async () => {
  const { w, dom } = await app({ queueSelection: null, appCovers: {
    nv_9781408884430: { catalogWorkId: reportId, url: 'https://images.isbndb.com/unrelated.jpg' },
  } });
  await until(() => w.document.querySelector('nav'));
  click(w, 'Book artwork');
  await until(() => w.document.querySelector('.artwork-queue-row')?.textContent.includes('No cover selected'));
  assert.equal(w.document.querySelector('.artwork-queue-row img[alt="Current catalog cover"]'), null);
  dom.window.close();
});

test('dismissing artwork reports still requires a reason', async () => {
  const { w, dom, calls } = await app();
  await until(() => w.document.querySelector('nav'));
  click(w, 'Book artwork');
  await until(() => w.document.querySelector('.artwork-queue-row'));
  click(w, 'Review');
  await until(() => w.document.querySelector('.cover-comparison'));
  click(w, 'Dismiss reports');
  const reason = w.document.querySelector('dialog textarea');
  assert.ok(reason.required);
  reason.form.dispatchEvent(new w.Event('submit', { cancelable: true }));
  assert.equal(calls.some(call => call.action === 'review_book_artwork'), false);
  reason.value = 'The reported issue could not be reproduced.';
  reason.form.dispatchEvent(new w.Event('submit', { cancelable: true }));
  await until(() => calls.some(call => call.action === 'review_book_artwork'));
  const decision = calls.find(call => call.action === 'review_book_artwork');
  assert.equal(decision.payload.decision, 'dismissed');
  assert.equal(decision.reason, reason.value);
  dom.window.close();
});

test('artwork review retains the current cover from the queue when the editor has no selection', async () => {
  const { w, dom, calls } = await app({ detailSelection: null });
  await until(() => w.document.querySelector('nav'));
  click(w, 'Book artwork');
  await until(() => w.document.querySelector('.artwork-queue-row'));
  click(w, 'Review');
  await until(() => w.document.querySelector('.cover-comparison'));
  assert.equal(w.document.querySelector('img[alt="Current catalog cover"]').src, 'https://images.isbndb.com/old.jpg');
  assert.equal(calls.some(call => call.action === 'book-cover-selection'), false);
  dom.window.close();
});

test('artwork review labels exact-edition artwork when no current selection is available', async () => {
  const url = 'https://images.isbndb.com/edition-cover.jpg';
  const { w, dom } = await app({ detailSelection: null, queueSelection: null, editionCover: url });
  await until(() => w.document.querySelector('nav'));
  click(w, 'Book artwork');
  await until(() => w.document.querySelector('.artwork-queue-row'));
  click(w, 'Review');
  await until(() => w.document.querySelector('img[alt="Catalog edition cover"]'));
  assert.equal(w.document.querySelector('img[alt="Catalog edition cover"]').src, url);
  assert.match(w.document.querySelector('.cover-comparison').textContent, /No current selection is available/);
  dom.window.close();
});

test('the navigation menu opens, closes on Escape, and closes after choosing a tab', async () => {
  const { w, dom, calls } = await app();
  await until(() => w.document.querySelector('nav'));
  const toggle = w.document.querySelector('[aria-controls="admin-navigation"]');
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  toggle.click();
  await until(() => !toggle.disabled);
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  toggle.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  toggle.click();
  click(w, 'Book artwork');
  await until(() => calls.some(call => call.action === 'book_reports'));
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  dom.window.close();
});
