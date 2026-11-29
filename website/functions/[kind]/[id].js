import { getSharedItem } from '../../public/share-links.mjs';

const appId = '6822523497';

export async function onRequestGet({ request, env, next }) {
  const url = new URL(request.url);
  const item = getSharedItem(url.pathname);
  if (!item) return next();

  const page = await env.ASSETS.fetch(new URL('/share/', url).href);
  if (!page.ok) return page;

  const banner = `<meta name="apple-itunes-app" content="app-id=${appId}, app-argument=${item.appUrl.replaceAll('&', '&amp;')}">`;
  const html = (await page.text()).replace('<!-- novori-share-banner -->', () => banner);
  const headers = new Headers(page.headers);
  headers.delete('content-length');
  headers.delete('content-encoding');
  headers.delete('etag');
  // Keep the landing page protections when Pages serves the HTML through a function.
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'no-referrer');
  headers.set('X-Frame-Options', 'DENY');
  headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (!headers.has('Content-Security-Policy'))
    headers.set('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'none'; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
  return new Response(html, { status: page.status, headers });
}
