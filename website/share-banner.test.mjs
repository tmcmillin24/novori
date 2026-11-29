import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { onRequestGet } from './functions/[kind]/[id].js';

const template = readFileSync(new URL('./public/share/index.html', import.meta.url), 'utf8');
const routes = JSON.parse(readFileSync(new URL('./public/_routes.json', import.meta.url), 'utf8'));
async function share(path) {
  return onRequestGet({
    request: new Request('https://novori.link' + path),
    env: { ASSETS: { fetch(url) {
      assert.equal(url, 'https://novori.link/share/');
      return new Response(template, { headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': "script-src 'self'",
        'Content-Length': String(Buffer.byteLength(template)),
      } });
    } } },
    next: () => new Response('Existing fallback'),
  });
}

test('all six share routes return Safari banner metadata in the initial document', async () => {
  for (const kind of ['book', 'post', 'stack', 'reader', 'club', 'club-event']) {
    assert.ok(routes.include.includes(`/${kind}/*`));
    const page = await share(`/${kind}/my%20item?ignored=1`);
    const html = await page.text();
    const arg = `novori://${kind}/my%20item` + (kind === 'book' ? '?source=shared' : '');
    assert.ok(html.includes(`<meta name="apple-itunes-app" content="app-id=6822523497, app-argument=${arg}">`));
    assert.ok(html.includes('Open in Novori'));
    assert.equal(page.headers.get('Content-Security-Policy'), "script-src 'self'");
    assert.equal(page.headers.has('Content-Length'), false);
  }
});

test('unrelated and malformed links keep their existing web fallback', async () => {
  for (const path of ['/support/', '/book/%00', '/book/', '/club/item/extra'])
    assert.equal(await (await share(path)).text(), 'Existing fallback');
});
