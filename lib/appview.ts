/**
 * The Bluesky AppView foto-log reads guestbooks (post threads), reply
 * permissions and follow relationships from. Bluesky's public AppView
 * unless APPVIEW_URL names another one, such as a self-hosted or
 * community AppView that serves the app.bsky.* read endpoints. Only https
 * in production, since its answers decide who may sign a guestbook; http
 * is allowed in local development (no PUBLIC_URL).
 */
export function appViewUrl(
  override: string | undefined = process.env.APPVIEW_URL,
  allowHttp: boolean = !process.env.PUBLIC_URL,
): string {
  const value = override?.trim().replace(/\/+$/, "");
  if (value) {
    try {
      const url = new URL(value);
      if (url.protocol === "https:" || (allowHttp && url.protocol === "http:")) return url.origin;
    } catch {
      // Fall through to the default.
    }
  }
  return "https://public.api.bsky.app";
}
