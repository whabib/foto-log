import "server-only";
import { absoluteUrl, getUnsubscribeKey } from "./config-server";
import { readUnsubscribeToken, type UnsubscribeTarget, unsubscribeToken } from "./unsubscribe";

/** The site's home page, absolute (no trailing slash), for the email header. */
export const siteUrl = () => absoluteUrl("");

/** The settings page, absolute, for message footers. */
export const settingsUrl = () => absoluteUrl("/settings/notifications");

/**
 * Unsubscribe links for `target`: `page` (in the email's footer) asks
 * before turning it off, so link scanners can't; `oneClick` is for the
 * List-Unsubscribe header, which mail apps POST to (RFC 8058).
 */
export function unsubscribeUrls(target: UnsubscribeTarget): { page: string; oneClick: string } {
  const t = encodeURIComponent(unsubscribeToken(getUnsubscribeKey(), target));
  return { page: absoluteUrl(`/unsubscribe?t=${t}`), oneClick: absoluteUrl(`/api/notify/unsubscribe?t=${t}`) };
}

/** The target of an unsubscribe token from a link, or null if it isn't valid. */
export function readToken(token: string | null | undefined): UnsubscribeTarget | null {
  return token ? readUnsubscribeToken(getUnsubscribeKey(), token) : null;
}
