import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { getSharedItem } from './public/share-links.mjs';

const source = readFileSync(new URL('./public/share.mjs', import.meta.url), 'utf8').replace(/^import .*;\n/gm, '');
function page({ store = '', userAgent = 'iPhone', path = '/book/123' } = {}) {
  const elements = new Map();
  const timers = new Map();
  const listeners = {};
  const document = { visibilityState: 'visible', getElementById(id) {
    if (!elements.has(id)) elements.set(id, { hidden: true, addEventListener(name, fn) { this[name] = fn; } });
    return elements.get(id);
  }, addEventListener(name, fn) { listeners[name] = fn; } };
  const redirects = [];
  const window = { location: { pathname: path, replace(url) { redirects.push(url); } },
    setTimeout(fn) { timers.set(1, fn); return 1; }, clearTimeout(id) { timers.delete(id); },
    addEventListener(name, fn) { listeners[name] = fn; } };
  runInNewContext(source, { getSharedItem, downloadConfig: { ios: store }, navigator: { userAgent, maxTouchPoints: 0 }, document, window });
  return { elements, timers, listeners, document, redirects };
}
const store = 'https://apps.apple.com/us/app/novori/id123456789';
test('before store publication the exact item opens in app and no store redirect runs', () => {
  const p = page();
  assert.equal(p.elements.get('open-item').href, 'novori://book/123?source=shared');
  assert.equal(p.timers.size, 0);
  assert.equal(p.elements.get('download-app').hidden, true);
});
test('a configured store link is available on iOS without redirecting the shared page', () => {
  const p = page({ store });
  assert.equal(p.elements.get('download-app').href, store);
  assert.equal(p.elements.get('download-app').hidden, false);
  assert.equal(p.timers.size, 0);
  assert.deepEqual(p.redirects, []);
  assert.equal(page({ store, userAgent: 'Android' }).elements.get('download-app').hidden, true);
  assert.equal(page({ store, path: '/book/' }).elements.get('download-app').hidden, true);
});
test('the open button still shows help if the browser cannot hand off to the app', () => {
  const p = page({ store });
  p.elements.get('open-item').click();
  assert.equal(p.elements.get('share-help').hidden, false);
  assert.equal(p.timers.size, 0);
});

test('profile, club, and event landing pages expose only their exact app destination', () => {
  for (const kind of ['reader', 'club', 'club-event']) {
    const p = page({ path: `/${kind}/123` });
    assert.equal(p.elements.get('open-item').href, `novori://${kind}/123`);
    assert.equal(p.elements.get('open-item').hidden, false);
    assert.equal(p.timers.size, 0);
  }
});
