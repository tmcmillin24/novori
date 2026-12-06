import assert from 'node:assert/strict';
import { test } from 'node:test';
import { COVER_CDN_ORIGIN, coverDeliveryUrl } from './urls.cjs';
import worker from './worker.mjs';

const path = '/edition/30438817/content.jpeg';
const storedKey = `hardcover${path}`;
const origin = `https://assets.hardcover.app${path}`;
const delivery = `${COVER_CDN_ORIGIN}/${storedKey}`;
const catalogPaths = [
  '/book_mappings/7332415/e3dcf34cb6632d5de4f946fbbd5d20558f3d69d6.jpeg',
  '/edition/30401209/56587784._SX98_.jpg',
  '/editions/1589497/2979196565308831-lf%202.jpeg',
  '/undefined/22913/ca08a3be-28ba-4ce4-bfda-0d36385d37d3.jpg',
  '/user/158020/62e9e1bd-3892-42e6-a0e8-a8b9955e0ae1.jpeg',
];
const bytes = Uint8Array.from([255, 216, 255, 224, 0, 16, 74, 70, 73, 70, 0, 1, 1, 0, 255, 217]);
const jpeg = () => new Response(bytes, { headers: { 'Content-Type': 'image/jpeg' } });

function harness(t, upstream, failWrites = false, coverPath = path) {
  const values = new Map();
  const order = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    order.push('download');
    assert.equal(url, `https://assets.hardcover.app${coverPath}`);
    assert.equal(options.redirect, 'manual');
    assert.equal(options.headers, undefined);
    return upstream();
  });
  const cache = new Map();
  const work = [];
  globalThis.caches = { default: {
    async match(key) { return cache.get(key.url)?.clone(); },
    async put(key, response) { cache.set(key.url, response); },
  } };
  t.after(() => { delete globalThis.caches; });
  const BOOK_COVERS = {
    async get(key) {
      order.push('read');
      const stored = values.get(key);
      return stored && { body: stored.body.slice(), httpMetadata: stored.httpMetadata };
    },
    async put(key, body, { httpMetadata, onlyIf }) {
      order.push('write');
      if (failWrites) throw new Error('bucket unavailable');
      assert.equal(key, `hardcover${coverPath}`);
      assert.equal(onlyIf.get('If-None-Match'), '*');
      if (!values.has(key)) values.set(key, { body: body.slice(), httpMetadata });
    },
  };
  return {
    values, order, cache, work,
    request: (url = delivery, init, allowDownload = true) => worker.fetch(new Request(url, init), {
      BOOK_COVERS, COVER_DOWNLOADS: { limit: async () => ({ success: allowDownload }) },
    }, {
      waitUntil: task => work.push(task),
    }),
  };
}

test('normalizes real Hardcover paths and preserves other catalog sources', () => {
  assert.equal(coverDeliveryUrl(origin), delivery);
  assert.equal(coverDeliveryUrl(`${origin}?cache=1#cover`), delivery);
  assert.equal(coverDeliveryUrl(origin.replace('https:', '')), delivery);
  const external = '/external_data/46789420/6823e1155b2785ae31ac59ccb752c4f33b599b35.jpeg';
  for (const source of [external, ...catalogPaths]) {
    assert.equal(coverDeliveryUrl(`https://assets.hardcover.app${source}`), `${COVER_CDN_ORIGIN}/hardcover${source}`);
  }
  for (const other of ['https://images.isbndb.com/cover.jpg', 'https://books.google.com/books?id=abc&jscmd=cover', 'file:///crop.jpg', delivery]) {
    assert.equal(coverDeliveryUrl(other), other);
  }
  for (const blocked of [
    origin.replace('https:', 'http:'),
    origin.replace('.app', '.app:8080'),
    origin.replace('assets.', 'api.'),
    origin.replace('.app/', '.app./'),
    origin.replace('https://', 'https://someone@'),
    `${origin}.svg`, 'https://assets.hardcover.app/static/cover.jpg',
  ]) assert.equal(coverDeliveryUrl(blocked), undefined, blocked);
});

for (const coverPath of catalogPaths) {
  test(`stores ${coverPath} through its mapped CDN URL`, async t => {
    const h = harness(t, jpeg, false, coverPath);
    const url = coverDeliveryUrl(`https://assets.hardcover.app${coverPath}`);
    const response = await h.request(url);
    assert.equal(response.status, 200);
    assert.deepEqual(h.values.get(`hardcover${coverPath}`).body, bytes);
  });
}

test('serves a verified JPEG with its actual type when Hardcover declares PNG', async t => {
  const mislabeled = '/editions/31224575/8766716655130942.png';
  const h = harness(t, () => new Response(bytes, { headers: { 'Content-Type': 'image/png' } }), false, mislabeled);
  const response = await h.request(coverDeliveryUrl(`https://assets.hardcover.app${mislabeled}`));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Content-Type'), 'image/jpeg');
  assert.equal(h.values.get(`hardcover${mislabeled}`).httpMetadata.contentType, 'image/jpeg');
});

test('stores bytes before serving and serves subsequent requests from edge or R2', async t => {
  const h = harness(t, jpeg);
  const response = await h.request(`${delivery}?tracking=unused`, { headers: { Cookie: 'ignored' } });
  assert.deepEqual(h.order, ['read', 'download', 'write', 'read']);
  assert.deepEqual(h.values.get(storedKey).body, bytes);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Content-Type'), 'image/jpeg');
  assert.match(response.headers.get('Cache-Control'), /s-maxage=604800/);
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), bytes);
  await Promise.all(h.work);
  assert.equal((await h.request()).status, 200);
  assert.equal(h.order.length, 4);
  h.cache.clear();
  assert.deepEqual(new Uint8Array(await (await h.request()).arrayBuffer()), bytes);
  assert.deepEqual(h.order, ['read', 'download', 'write', 'read', 'read']);
});

test('concurrent requests for the same cold cover share the download', async t => {
  const h = harness(t, jpeg);
  const responses = await Promise.all([h.request(), h.request(), h.request()]);
  assert.deepEqual(responses.map(r => r.status), [200, 200, 200]);
  assert.equal(h.order.filter(op => op === 'download').length, 1);
  assert.equal(h.order.filter(op => op === 'write').length, 1);
});

test('unsupported paths and methods never contact R2 or a remote origin', async t => {
  const h = harness(t, jpeg);
  for (const invalid of [
    '/?url=https://assets.hardcover.app/edition/42/content.jpeg',
    '/hardcover/edition/42/cover.svg', '/hardcover/edition/42/%2foutside.jpg',
    '/hardcover/edition/42/cover%2foutside.jpg', '/hardcover/edition/42/cover%2520.jpg',
    '/hardcover/user/158020/62e9e1bd-3892-42e6-a0e8-a8b9955e0ae2.jpeg',
    '/hardcover/undefined/22913/ca08a3be-28ba-4ce4-bfda-0d36385d37d4.jpg',
    '/hardcover/assets.hardcover.app/edition/42/content.jpeg',
  ]) assert.equal((await h.request(`${COVER_CDN_ORIGIN}${invalid}`)).status, 404);
  assert.equal((await h.request(delivery, { method: 'POST' })).status, 405);
  assert.deepEqual(h.order, []);
});

test('rate limiting protects cold downloads while stored images remain available', async t => {
  const h = harness(t, jpeg);
  assert.equal((await h.request(delivery, undefined, false)).status, 429);
  assert.deepEqual(h.order, ['read']);
  assert.equal((await h.request()).status, 200);
  h.cache.clear();
  assert.equal((await h.request(delivery, undefined, false)).status, 200);
  assert.equal(h.order.filter(op => op === 'download').length, 1);
});

test('refuses redirects, invalid image types and oversized streams', async t => {
  const oversizedStream = () => new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(5 * 1024 * 1024 + 1)); controller.close(); },
  });
  const cases = [
    [Response.redirect('https://elsewhere.example/cover.jpeg'), 502],
    [new Response('gone', { status: 404 }), 404],
    [new Response('<svg>', { headers: { 'Content-Type': 'image/svg+xml' } }), 502],
    [new Response('<html>mislabelled page</html>', { headers: { 'Content-Type': 'image/jpeg' } }), 502],
    [new Response(oversizedStream(), { headers: { 'Content-Type': 'image/jpeg' } }), 502],
  ];
  const h = harness(t, () => cases.shift()[0]);
  for (const [, status] of [...cases]) {
    const response = await h.request();
    assert.equal(response.status, status);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.equal(response.headers.get('Location'), null);
    assert.equal(h.values.size, 0);
  }
});

test('storage failures never fall back to sending an upstream image or redirect', async t => {
  const h = harness(t, jpeg, true);
  t.mock.method(console, 'error', () => {});
  const response = await h.request();
  assert.equal(response.status, 502);
  assert.equal(response.headers.get('Location'), null);
  assert.equal(await response.text(), 'Cover unavailable.');
  assert.equal(h.cache.size, 0);
});
