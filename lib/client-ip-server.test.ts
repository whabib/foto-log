import { describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
const { clientIpFrom } = await import("./client-ip-server");

describe("clientIpFrom", () => {
  it("takes the client the load balancer saw, not the one before it", () => {
    expect(clientIpFrom("203.0.113.10, 136.81.16.163")).toBe("203.0.113.10");
  });

  it("ignores entries the client wrote", () => {
    expect(clientIpFrom("1.1.1.1, 2.2.2.2,203.0.113.10,136.81.16.163")).toBe("203.0.113.10");
    expect(clientIpFrom("not an ip,203.0.113.10,136.81.16.163")).toBe("203.0.113.10");
  });

  it("skips Google front ends after the load balancer", () => {
    expect(clientIpFrom("203.0.113.10,136.81.16.163,35.191.0.20")).toBe("203.0.113.10");
  });

  it("works over IPv6", () => {
    expect(clientIpFrom("2001:db8::1,2600:1901:0:461c::")).toBe("2001:db8::1");
  });

  it("takes a lone entry, as in local development", () => {
    expect(clientIpFrom("127.0.0.1")).toBe("127.0.0.1");
    expect(clientIpFrom(null)).toBeNull();
    expect(clientIpFrom("")).toBeNull();
  });
});
