import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

test('cached series search reads only eligible edition records and is service-only', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role;
      create table public.book_api_cache(
        provider text, request_key text, response_json jsonb, fetched_at timestamptz, stale_until timestamptz
      );
    `);
    const sql = await readFile(new URL('../../supabase/migrations/20261128160000_cached_series_search.sql', import.meta.url), 'utf8');
    await db.exec(sql);
    await db.exec(sql);
    await db.exec(`
      insert into public.book_api_cache values
        ('hardcover_series', 'resolved-edition:v1:23:31', '{"id":"verified","volumeInfo":{"title":"Cursé: The Heart"}}', now(), now() + interval '1 day'),
        ('hardcover_series', 'resolved-edition:v1:23:32', '{"id":"expired","volumeInfo":{"title":"Curse the Heart"}}', now(), now() - interval '1 day'),
        ('hardcover_series', 'series:v7:test:1', '{"id":"wrong-key","volumeInfo":{"title":"Curse the Heart"}}', now(), now() + interval '1 day'),
        ('isbndb', 'resolved-edition:v1:23:33', '{"id":"wrong-provider","volumeInfo":{"title":"Curse the Heart"}}', now(), now() + interval '1 day'),
        ('hardcover_series', 'resolved-edition:v1:31:56', '{"id":"labeled","volumeInfo":{"title":"The Well of Ascension: Book Two of Mistborn (Mistborn (2))"}}', now(), now() + interval '1 day');
    `);
    const search = titles => db.query('select metadata from public.novori_search_cached_series_editions($1)', [titles]);
    assert.deepEqual((await search(['curse the heart'])).rows.map(row => row.metadata.id), ['verified']);
    assert.deepEqual((await search(['the well of ascension'])).rows.map(row => row.metadata.id), ['labeled']);
    assert.deepEqual((await search(['another title'])).rows, []);
    assert.deepEqual((await search(Array(7).fill('curse the heart'))).rows, []);

    for (const [role, expected] of [['service_role', true], ['authenticated', false], ['anon', false]]) {
      const { rows } = await db.query('select has_function_privilege($1, $2, $3) as allowed',
        [role, 'public.novori_search_cached_series_editions(text[])', 'execute']);
      assert.equal(rows[0].allowed, expected);
    }
  } finally {
    await db.close();
  }
});
