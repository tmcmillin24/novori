# Novori cover delivery

Novori keeps the original artwork URL and provider metadata in Supabase. The app and admin resolve Hardcover artwork to `covers.novori.link` when it is displayed. On the first request, the Cloudflare Worker downloads the image and stores it in the private `novori-book-covers` R2 bucket before serving it. Clients only receive image bytes from Novori. The Worker accepts the supported Hardcover book, edition and external-data image paths on `assets.hardcover.app`. It rejects redirects, non-image responses and images over 5 MiB. ISBNdb, Google Books and Open Library continue using their existing delivery URLs.

## Deploy the CDN before publishing either client

From the repository root, use the Cloudflare account that manages `novori.link`. Enable R2 in the dashboard if Cloudflare prompts for it. Create the Standard bucket once and keep its public access disabled.

```sh
npx wrangler login
npx wrangler r2 bucket create novori-book-covers
npx wrangler deploy --config covers-cdn/wrangler.jsonc
```

Wrangler configures the Worker custom domain and Cloudflare provisions the DNS record and certificate. The Worker runs at `covers.novori.link` with the bucket bound as `BOOK_COVERS`.

## Warm existing selected artwork

Run this read-only query in the Novori Supabase SQL editor and export the single `url` column to `hardcover-covers.csv`. Include an uncached book from Discover in the rollout check, since feed artwork can also be encountered before a selection is persisted.

```sql
select distinct c.url
from public.book_cover_selections s
join public.book_cover_candidates c on c.id = s.candidate_id
where c.provider = 'hardcover'
order by c.url;
```

```sh
node covers-cdn/warm-covers.mjs ~/Downloads/hardcover-covers.csv
```

Resolve any unsupported path or failed download that corresponds to active artwork before rollout. If a cover is in a generic folder such as `user`, verify the image against its Novori catalog entry before adding the exact path to `reviewedCoverPaths` in `urls.cjs`. A newly discovered cover will be downloaded and stored when first requested. Warming requests and the Worker's cold downloads use the image endpoint without making a Hardcover metadata API call.

## Verify and publish

1. Fetch a known CDN URL with `curl -fsS -D - -o /dev/null "$COVER_URL"`. Check for `200` and an image content type. Confirm the corresponding key exists in R2 under `hardcover/`.
2. In the update's app build and admin preview, inspect a cold-cache visit to Discover, series, Library, a saved post and the admin cover picker. Verify cover requests go to `covers.novori.link`. Compare a manually selected cover before and after the change and verify the admin's full-image link also uses the CDN.
3. Publish the admin update and distribute the updated iOS build after both checks pass. Installed older builds can still request raw Hardcover URLs. Use the updated build for any App Review submission and for confirming the new delivery path to Hardcover.

## Cache and retention

Responses can be cached at Cloudflare's edge for seven days and by browsers for one day. R2 keeps the files across edge-cache expiry, so expiry does not cause a new Hardcover download. There is no automatic deletion schedule for current artwork. Keep files in Standard storage and track bucket size and operation counts in Cloudflare. If a specific source image must be refreshed, remove its `hardcover/…` object in R2 and purge its CDN URL. The next request stores a new copy. If an image must be removed from Novori, remove its catalog use and block its source in the Worker before deleting the R2 object and purging that URL.
