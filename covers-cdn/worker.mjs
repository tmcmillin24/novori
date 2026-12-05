import { HARDCOVER_ASSET_ORIGIN, HARDCOVER_COVER_PREFIX, hardcoverCoverPath } from './urls.cjs';

const maxCoverBytes = 5 * 1024 * 1024;
const maxParallelDownloads = 10;
const pending = new Map();
const coverTypes = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif']);
const cacheControl = 'public, max-age=86400, s-maxage=604800';

function failure(status, message) {
  return new Response(message, { status, headers: { 'Cache-Control': 'no-store' } });
}

function serveCover(object) {
  return new Response(object.body, {
    headers: {
      'Content-Type': object.httpMetadata.contentType,
      'Cache-Control': cacheControl,
      'Access-Control-Allow-Origin': '*',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

async function readCoverBytes(stream) {
  const reader = stream.getReader();
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maxCoverBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function hasImageSignature(bytes, type) {
  if (!bytes || bytes.length < 16) return false;
  const header = String.fromCharCode(...bytes.subarray(0, 16));
  switch (type) {
    case 'image/jpeg': return header.startsWith('\xff\xd8\xff');
    case 'image/png': return header.startsWith('\x89PNG\r\n\x1a\n');
    case 'image/gif': return header.startsWith('GIF87a') || header.startsWith('GIF89a');
    case 'image/webp': return header.startsWith('RIFF') && header.slice(8, 12) === 'WEBP';
    case 'image/avif': return header.slice(4, 12) === 'ftypavif' || header.slice(4, 12) === 'ftypavis';
  }
  return false;
}

async function storeCover(bucket, key, path) {
  const response = await fetch(`${HARDCOVER_ASSET_ORIGIN}${path}`, {
    redirect: 'manual',
    signal: AbortSignal.timeout(8000),
  });
  const type = response.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase();
  const length = Number(response.headers.get('Content-Length'));
  if (response.status !== 200 || !coverTypes.has(type) || length > maxCoverBytes || !response.body) {
    await response.body?.cancel();
    return response.status === 404 || response.status === 410 ? 404 : 502;
  }
  const bytes = await readCoverBytes(response.body);
  if (!hasImageSignature(bytes, type)) return 502;

  await bucket.put(key, bytes, {
    onlyIf: new Headers({ 'If-None-Match': '*' }),
    httpMetadata: { contentType: type },
  });
  return 200;
}

export default {
  async fetch(request, env, ctx) {
    if (request.method !== 'GET') return failure(405, 'Use GET to request a cover.');
    const url = new URL(request.url);
    const path = url.pathname.startsWith(HARDCOVER_COVER_PREFIX)
      ? hardcoverCoverPath(url.pathname.slice(HARDCOVER_COVER_PREFIX.length))
      : undefined;
    if (!path) return failure(404, 'Cover not found.');

    const key = `hardcover${path}`;
    const cache = globalThis.caches?.default;
    const cacheKey = new Request(`${url.origin}/${key}`);
    try {
      const cached = await cache?.match(cacheKey).catch(() => undefined);
      if (cached) return cached;

      let object = await env.BOOK_COVERS.get(key);
      if (!object) {
        const client = request.headers.get('CF-Connecting-IP') ?? 'unknown';
        const { success } = await env.COVER_DOWNLOADS.limit({ key: client });
        if (!success) return failure(429, 'Too many new cover requests.');
        let download = pending.get(key);
        if (!download) {
          if (pending.size >= maxParallelDownloads) return failure(503, 'Cover service is busy.');
          download = storeCover(env.BOOK_COVERS, key, path).finally(() => pending.delete(key));
          pending.set(key, download);
        }
        const status = await download;
        if (status !== 200) return failure(status, 'Cover unavailable.');
        object = await env.BOOK_COVERS.get(key);
      }
      if (!object || !coverTypes.has(object.httpMetadata?.contentType)) return failure(502, 'Cover unavailable.');

      const response = serveCover(object);
      if (cache) ctx.waitUntil(cache.put(cacheKey, response.clone()).catch(() => {}));
      return response;
    } catch (error) {
      console.error('Cover delivery failed', key, error instanceof Error ? error.name : 'UnknownError');
      return failure(502, 'Cover unavailable.');
    }
  },
};
