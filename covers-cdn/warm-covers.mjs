import { readFile } from 'node:fs/promises';
import { setTimeout } from 'node:timers/promises';
import { COVER_CDN_ORIGIN, HARDCOVER_COVER_PREFIX, coverDeliveryUrl } from './urls.cjs';

const file = process.argv[2];
if (!file) {
  console.error('Usage: node covers-cdn/warm-covers.mjs hardcover-covers.csv');
  process.exit(1);
}

const rows = (await readFile(file, 'utf8')).split(/\r?\n/);
const urls = new Map();
for (const row of rows) {
  const source = row.trim().replace(/^"(.*)"$/, '$1');
  if (!source || source.toLowerCase() === 'url') continue;
  const delivery = coverDeliveryUrl(source);
  if (delivery?.startsWith(`${COVER_CDN_ORIGIN}${HARDCOVER_COVER_PREFIX}/`)) {
    urls.set(delivery, source);
  } else {
    console.error(`Unsupported source: ${source}`);
    process.exitCode = 1;
  }
}

let warmed = 0;
for (const [delivery, source] of urls) {
  try {
    const response = await fetch(delivery, { redirect: 'error', signal: AbortSignal.timeout(20000) });
    if (response.status !== 200 || !response.headers.get('Content-Type')?.startsWith('image/')) {
      await response.body?.cancel();
      throw new Error(`HTTP ${response.status}`);
    }
    await response.arrayBuffer();
    warmed++;
  } catch (error) {
    console.error(`Could not warm ${source}: ${error.message}`);
    process.exitCode = 1;
  }
  await setTimeout(450);
}
console.log(`Verified ${warmed} of ${urls.size} supported covers.`);
