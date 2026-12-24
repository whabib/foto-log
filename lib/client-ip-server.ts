import "server-only";
import { headers } from "next/headers";

/** The client's IP address. Behind the load balancer, it's the first entry of X-Forwarded-For. */
export async function clientIp(): Promise<string> {
  const h = await headers();
  return h.get("x-forwarded-for")?.split(",")[0]?.trim() || h.get("x-real-ip") || "unknown";
}
