import { moderationMediaUrl } from '../lib/moderation-media-url';
import type { ImageProps } from 'react-native';
import { Image as ExpoImage } from 'expo-image';
import { useCallback, useEffect, useSyncExternalStore } from 'react';
import type { CanonicalCoverInput } from '../lib/canonical-book-covers';
import {
  getCanonicalBookCover,
  reportBookCoverFailure,
  canonicalCoverKey,
  resolveCanonicalBookCover,
  subscribeCanonicalBookCovers,
} from '../lib/canonical-book-covers';

type Props = Omit<ImageProps, 'source'> & CanonicalCoverInput;

// Use the catalog's selected artwork at every size. A CDN delivery failure
// shouldn't mark the catalog's original image as bad.
export default function BookCoverImage({
  googleBookId, hardcoverBookId, isbn, isbns, imageLinks, existingCoverUrl,
  resizeMode, onError, ...imageProps
}: Props) {
  const input = { googleBookId, hardcoverBookId, isbn, isbns, imageLinks, existingCoverUrl };
  const key = canonicalCoverKey(input);
  const subscribe = useCallback((listener: () => void) => subscribeCanonicalBookCovers(listener, key), [key]);
  const url = useSyncExternalStore(
    subscribe,
    () => getCanonicalBookCover(input),
    () => null,
  );
  const isbnKey = (isbns ?? []).join(',');
  useEffect(() => {
    void resolveCanonicalBookCover({ googleBookId, hardcoverBookId, isbn, isbns, imageLinks, existingCoverUrl });
  }, [googleBookId, hardcoverBookId, isbn, isbnKey, imageLinks, existingCoverUrl]);

  const contentFit = resizeMode === 'contain' ? 'contain' : resizeMode === 'center' ? 'none' :
    resizeMode === 'stretch' ? 'fill' : 'cover';
  const displayUrl = moderationMediaUrl(url);
  return <ExpoImage
    {...(imageProps as any)}
    source={displayUrl ? { uri: displayUrl } : null}
    cachePolicy="memory-disk"
    contentFit={contentFit}
    transition={0}
    recyclingKey={`${googleBookId ?? isbn ?? isbnKey}:${url ?? 'pending'}`}
    onError={event => {
      if (displayUrl === url) reportBookCoverFailure(input, url);
      onError?.(event as any);
    }}
  />;
}
