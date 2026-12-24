import "server-only";
import { BlockList, isIP } from "node:net";
import { headers } from "next/headers";

/**
 * Addresses that are our own proxies, never a client: the load balancer's
 * forwarding rules (docs/infra.md, Edge) and Google's front-end ranges.
 */
const PROXIES = new BlockList();
PROXIES.addAddress("136.81.16.163");
PROXIES.addAddress("2600:1901:0:461c::", "ipv6");
PROXIES.addSubnet("35.191.0.0", 16);
PROXIES.addSubnet("130.211.0.0", 22);

function isProxy(ip: string): boolean {
  const family = isIP(ip);
  if (family === 0) return false;
  return PROXIES.check(ip, family === 6 ? "ipv6" : "ipv4");
}

/**
 * The client's address from an X-Forwarded-For value. The load balancer
 * appends `CLIENT_IP,LOAD_BALANCER_IP` to whatever the client sent, so only
 * the right-hand entries can be trusted: this skips our own proxies from the
 * right and takes the next one. Anything further left was written by the
 * client and is ignored.
 */
export function clientIpFrom(forwardedFor: string | null): string | null {
  const hops = (forwardedFor ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  for (let i = hops.length - 1; i >= 0; i--) {
    if (!isProxy(hops[i])) return hops[i];
  }
  return null;
}

/** The client's IP address, as seen by the load balancer. */
export async function clientIp(): Promise<string> {
  const h = await headers();
  return clientIpFrom(h.get("x-forwarded-for")) || h.get("x-real-ip") || "unknown";
}
