const COVER_CDN_ORIGIN = 'https://covers.novori.link';
const HARDCOVER_ASSET_ORIGIN = 'https://assets.hardcover.app';
const HARDCOVER_COVER_PREFIX = '/hardcover';

const coverPath = /^\/(?:books?|editions?|external_data|book_mappings)\/\d{1,20}\/(?:[a-z\d_-]{1,96}\/){0,3}[a-z\d_-](?:[a-z\d._-]|%20){0,127}\.(?:jpe?g|png|webp|gif|avif)$/i;

// These catalog covers were verified individually because their folders also
// hold images that aren't book artwork.
const reviewedCoverPaths = new Set([
  '/undefined/22913/ca08a3be-28ba-4ce4-bfda-0d36385d37d3.jpg', // A Promise So Bold and Broken
  '/user/158020/62e9e1bd-3892-42e6-a0e8-a8b9955e0ae1.jpeg', // Under the Iron Sky
]);

function hardcoverCoverPath(path) {
  return path.length <= 384 && (coverPath.test(path) || reviewedCoverPaths.has(path)) ? path : undefined;
}

/** Resolve a display URL while keeping the original URL as the catalog identity. */
function coverDeliveryUrl(uri) {
  if (typeof uri !== 'string' || !uri) return undefined;
  let url;
  try { url = new URL(uri, COVER_CDN_ORIGIN); } catch { return uri; }
  const host = url.hostname.replace(/\.+$/, '');
  if (host !== 'hardcover.app' && !host.endsWith('.hardcover.app')) return uri;
  if (url.origin !== HARDCOVER_ASSET_ORIGIN || url.username || url.password) return undefined;
  const path = hardcoverCoverPath(url.pathname);
  return path ? `${COVER_CDN_ORIGIN}${HARDCOVER_COVER_PREFIX}${path}` : undefined;
}

exports.COVER_CDN_ORIGIN = COVER_CDN_ORIGIN;
exports.HARDCOVER_ASSET_ORIGIN = HARDCOVER_ASSET_ORIGIN;
exports.HARDCOVER_COVER_PREFIX = HARDCOVER_COVER_PREFIX;
exports.hardcoverCoverPath = hardcoverCoverPath;
exports.coverDeliveryUrl = coverDeliveryUrl;
