// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import { describe, test, expect, afterEach } from "bun:test";
import { assertUrlAllowed, isBlockedAddress, OutboundError, parseIPv6 } from "../src/engine/net.ts";

describe("isBlockedAddress", () => {
  const blocked: Record<string, string[]> = {
    loopback: ["127.0.0.1", "127.255.255.254", "::1"],
    unspecified: ["0.0.0.0", "::"],
    private: ["10.0.0.1", "172.16.0.1", "172.31.255.255", "192.168.1.1"],
    cgnat: ["100.64.0.1", "100.127.255.255"],
    linkLocal: ["169.254.1.1", "fe80::1"],
    metadata: ["169.254.169.254", "fd00:ec2::254"],
    uniqueLocal: ["fc00::1", "fd12:3456::1"],
    multicastReserved: ["224.0.0.1", "239.255.255.250", "255.255.255.255", "240.0.0.1", "ff02::1"],
    benchmarking: ["198.18.0.1", "198.19.255.255"],
    ipv4MappedIPv6: ["::ffff:127.0.0.1", "::ffff:10.0.0.1", "::ffff:169.254.169.254", "::ffff:7f00:1"],
    ipv4CompatIPv6: ["::127.0.0.1"],
    nat64: ["64:ff9b::7f00:1", "64:ff9b::a00:1"],
    sixToFour: ["2002:7f00:1::1", "2002:c0a8:101::1"],
    teredo: ["2001:0:4136:e378:8000:63bf:3fff:fdd2"],
    siteLocal: ["fec0::1"],
    notAnIp: ["localhost", "example.com", "", "1.2.3", "::gggg"],
  };
  for (const [cls, addrs] of Object.entries(blocked)) {
    test(`blocks ${cls}`, () => {
      for (const a of addrs) expect({ a, blocked: isBlockedAddress(a) }).toEqual({ a, blocked: true });
    });
  }

  test("allows public unicast", () => {
    for (const a of ["8.8.8.8", "1.1.1.1", "93.184.216.34", "172.32.0.1", "100.128.0.1", "192.169.0.1",
      "2606:4700:4700::1111", "2001:4860:4860::8888", "::ffff:8.8.8.8", "64:ff9b::808:808", "2002:808:808::1"]) {
      expect({ a, blocked: isBlockedAddress(a) }).toEqual({ a, blocked: false });
    }
  });

  test("parseIPv6 handles zone ids and embedded IPv4", () => {
    expect(parseIPv6("fe80::1%eth0")?.slice(0, 2)).toEqual([0xfe, 0x80]);
    expect(parseIPv6("::ffff:1.2.3.4")?.slice(10)).toEqual([0xff, 0xff, 1, 2, 3, 4]);
    expect(parseIPv6("1::2::3")).toBeNull();
  });
});

describe("assertUrlAllowed + IMP_OUTBOUND_ALLOWLIST", () => {
  const saved = process.env.IMP_OUTBOUND_ALLOWLIST;
  afterEach(() => {
    if (saved === undefined) delete process.env.IMP_OUTBOUND_ALLOWLIST;
    else process.env.IMP_OUTBOUND_ALLOWLIST = saved;
  });
  const sig = () => AbortSignal.timeout(5000);
  async function category(url: string): Promise<string | null> {
    try { await assertUrlAllowed(new URL(url), sig()); return null; }
    catch (e) { return e instanceof OutboundError ? e.category : `other:${(e as Error).message}`; }
  }

  test("literal private / metadata / mapped addresses are blocked without an allowlist", async () => {
    process.env.IMP_OUTBOUND_ALLOWLIST = "";
    expect(await category("http://127.0.0.1:28602/x")).toBe("blocked");
    expect(await category("http://169.254.169.254/latest/meta-data")).toBe("blocked");
    expect(await category("http://[::ffff:127.0.0.1]:80/")).toBe("blocked");
    expect(await category("http://[::1]/")).toBe("blocked");
    expect(await category("http://10.1.2.3/")).toBe("blocked");
  });

  test("hostnames resolving to loopback are blocked", async () => {
    process.env.IMP_OUTBOUND_ALLOWLIST = "";
    expect(await category("http://localhost:28602/")).toBe("blocked");
  });

  test("allowlisted host:port passes, other ports of the same host do not", async () => {
    process.env.IMP_OUTBOUND_ALLOWLIST = "localhost:28602, 127.0.0.1:9999";
    expect(await category("http://localhost:28602/customers")).toBeNull();
    expect(await category("http://LOCALHOST:28602/")).toBeNull();
    expect(await category("http://127.0.0.1:9999/")).toBeNull();
    expect(await category("http://localhost:28603/")).toBe("blocked");
    expect(await category("http://127.0.0.1:80/")).toBe("blocked");
  });

  test("default ports are used for allowlist matching", async () => {
    process.env.IMP_OUTBOUND_ALLOWLIST = "127.0.0.1:80,127.0.0.1:443";
    expect(await category("http://127.0.0.1/")).toBeNull();
    expect(await category("https://127.0.0.1/")).toBeNull();
  });

  test("non-http schemes and URL credentials are refused", async () => {
    process.env.IMP_OUTBOUND_ALLOWLIST = "localhost:28602";
    expect(await category("file:///etc/passwd")).toBe("invalid_url");
    expect(await category("ftp://8.8.8.8/")).toBe("invalid_url");
    expect(await category("http://user:pw@localhost:28602/")).toBe("invalid_url");
  });

  test("public literal address is allowed (no DNS needed)", async () => {
    process.env.IMP_OUTBOUND_ALLOWLIST = "";
    expect(await category("https://8.8.8.8/")).toBeNull();
  });
});
