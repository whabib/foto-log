import { serveBlob } from "@/lib/blob-proxy-route";

export const dynamic = "force-dynamic";

/** A member's image, as a thumbnail. See serveBlob. */
export async function GET(_request: Request, ctx: RouteContext<"/api/blob/[did]/[cid]/thumb">) {
  return serveBlob(await ctx.params, { thumb: true });
}
