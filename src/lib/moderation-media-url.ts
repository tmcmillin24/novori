import { coverDeliveryUrl } from '../../covers-cdn/urls.cjs';

/** Resolve image delivery at render time, including URLs from old local caches. */
export function moderationMediaUrl(uri: string | null | undefined): string | undefined {
  const deliveryUrl = coverDeliveryUrl(uri);
  if (!uri || deliveryUrl !== uri) return deliveryUrl;
  const origin = process.env.EXPO_PUBLIC_MODERATION_MEDIA_ORIGIN?.replace(/\/$/, '');
  const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL?.replace(/\/$/, '');
  if (!origin || !supabaseUrl) return uri;
  const prefix = `${supabaseUrl}/storage/v1/object/public/`;
  if (!uri.startsWith(prefix) || !/^(avatars|post-media|club-covers)\//.test(uri.slice(prefix.length))) return uri;
  return `${origin}/${uri.slice(prefix.length)}`;
}
