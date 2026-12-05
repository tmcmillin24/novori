export const COVER_CDN_ORIGIN: string;
export const HARDCOVER_ASSET_ORIGIN: string;
export const HARDCOVER_COVER_PREFIX: string;
export function hardcoverCoverPath(path: string): string | undefined;
export function coverDeliveryUrl(uri: string | null | undefined): string | undefined;
