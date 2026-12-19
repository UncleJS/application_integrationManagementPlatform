// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
//
// Outbound safety (no DB, no server): the address classes used before every
// call to n8n and the Git host, the transport rule for base URLs that receive
// a secret, and the cron check of the generator.
import { describe, test, expect, afterEach } from "bun:test";
import { assertOutboundAllowed, assertTransport, classifyAddress, isLoopbackHost, OutboundBlockedError } from "../src/shared/net.ts";
import { normalizeBaseUrl } from "../src/adapters/execution.ts";
import { isCronExpression } from "../src/generate/n8nSkeleton.ts";

const hostOf = (raw: string) => new URL(raw).hostname;
const resolver = (map: Record<string, string[]>) => async (host: string) => {
  const a = map[host];
  if (!a) throw new Error("ENOTFOUND");
  return a;
};

describe("classifyAddress", () => {
  test("metadata, unspecified, multicast and link-local addresses are blocked", () => {
    for (const ip of ["169.254.169.254", "0.0.0.0", "224.0.0.1", "255.255.255.255", "[::]", "[fe80::1]", "fe80::1%eth0", "[ff02::1]"]) {
      expect(classifyAddress(ip)).toBe("blocked");
    }
  });

  test("IPv4-mapped and translated forms are classified by the embedded IPv4 address", () => {
    expect(classifyAddress("[::ffff:169.254.169.254]")).toBe("blocked");
    expect(classifyAddress("[::ffff:a9fe:a9fe]")).toBe("blocked");
    expect(classifyAddress("64:ff9b::a9fe:a9fe")).toBe("blocked");
    expect(classifyAddress("2002:a9fe:a9fe::1")).toBe("blocked");
    expect(classifyAddress("::ffff:10.0.0.1")).toBe("private");
    expect(classifyAddress("::ffff:8.8.8.8")).toBe("public");
  });

  test("private, loopback and public addresses", () => {
    for (const ip of ["10.0.0.1", "172.16.0.1", "192.168.1.1", "127.0.0.1", "100.64.0.1", "[fd00::1]", "::1"]) {
      expect(classifyAddress(ip)).toBe("private");
    }
    for (const ip of ["8.8.8.8", "172.32.0.1", "[2001:4860:4860::8888]"]) expect(classifyAddress(ip)).toBe("public");
    expect(classifyAddress("n8n.example.com")).toBeNull();
    expect(classifyAddress("999.1.1.1")).toBeNull();
  });

  test("odd IPv4 spellings are canonical once parsed as a URL", () => {
    expect(hostOf("http://2130706433/")).toBe("127.0.0.1");
    expect(hostOf("http://0x7f.1/")).toBe("127.0.0.1");
    expect(hostOf("http://0177.0.0.1/")).toBe("127.0.0.1");
    expect(hostOf("http://0xa9fea9fe/")).toBe("169.254.169.254");
    expect(classifyAddress(hostOf("http://0xa9fea9fe/"))).toBe("blocked");
    expect(isLoopbackHost(hostOf("http://2130706433/"))).toBe(true);
    expect(isLoopbackHost(hostOf("http://[::ffff:127.0.0.1]/"))).toBe(true);
    expect(isLoopbackHost("localhost.")).toBe(true);
    expect(isLoopbackHost("10.0.0.1")).toBe(false);
  });
});

describe("assertOutboundAllowed", () => {
  const saved = process.env.IMP_OUTBOUND_BLOCK_PRIVATE;
  afterEach(() => {
    if (saved === undefined) delete process.env.IMP_OUTBOUND_BLOCK_PRIVATE;
    else process.env.IMP_OUTBOUND_BLOCK_PRIVATE = saved;
  });

  test("a name is refused when any address it resolves to is blocked", async () => {
    const r = resolver({ "evil.example": ["8.8.8.8", "169.254.169.254"], "ok.example": ["8.8.8.8", "2001:4860:4860::8888"] });
    await expect(assertOutboundAllowed("https://evil.example/api/v1", r)).rejects.toBeInstanceOf(OutboundBlockedError);
    await expect(assertOutboundAllowed("https://ok.example/api/v1", r)).resolves.toBeUndefined();
  });

  test("IP literals are checked without a lookup; unresolvable names are refused", async () => {
    const never = async () => { throw new Error("no lookup expected"); };
    await expect(assertOutboundAllowed("http://169.254.169.254/latest/meta-data", never)).rejects.toBeInstanceOf(OutboundBlockedError);
    await expect(assertOutboundAllowed("http://[::ffff:a9fe:a9fe]/", never)).rejects.toBeInstanceOf(OutboundBlockedError);
    await expect(assertOutboundAllowed("http://0xa9fea9fe/", never)).rejects.toBeInstanceOf(OutboundBlockedError);
    await expect(assertOutboundAllowed("https://8.8.8.8/", never)).resolves.toBeUndefined();
    await expect(assertOutboundAllowed("https://nowhere.example/", resolver({}))).rejects.toBeInstanceOf(OutboundBlockedError);
    await expect(assertOutboundAllowed("ftp://8.8.8.8/", never)).rejects.toBeInstanceOf(OutboundBlockedError);
  });

  test("private addresses are allowed by default and refused with IMP_OUTBOUND_BLOCK_PRIVATE=1", async () => {
    const r = resolver({ "n8n.lan": ["10.0.0.5"] });
    delete process.env.IMP_OUTBOUND_BLOCK_PRIVATE;
    await expect(assertOutboundAllowed("https://n8n.lan/", r)).resolves.toBeUndefined();
    await expect(assertOutboundAllowed("http://127.0.0.1:5678/", r)).resolves.toBeUndefined();
    await expect(assertOutboundAllowed("http://localhost:5678/", r)).resolves.toBeUndefined();
    process.env.IMP_OUTBOUND_BLOCK_PRIVATE = "1";
    await expect(assertOutboundAllowed("https://n8n.lan/", r)).rejects.toBeInstanceOf(OutboundBlockedError);
    await expect(assertOutboundAllowed("http://127.0.0.1:5678/", r)).rejects.toBeInstanceOf(OutboundBlockedError);
    await expect(assertOutboundAllowed("http://localhost:5678/", r)).rejects.toBeInstanceOf(OutboundBlockedError);
  });
});

describe("transport rule for base URLs that receive a secret", () => {
  test("Git: https, or http to a loopback host only", () => {
    expect(() => assertTransport(new URL("https://git.example.com/api/v1"), "apiBaseUrl")).not.toThrow();
    expect(() => assertTransport(new URL("http://127.0.0.1:3000/api/v1"), "apiBaseUrl")).not.toThrow();
    expect(() => assertTransport(new URL("http://localhost:3000/api/v1"), "apiBaseUrl")).not.toThrow();
    expect(() => assertTransport(new URL("http://git.example.com/api/v1"), "apiBaseUrl")).toThrow(/https/);
    expect(() => assertTransport(new URL("http://10.0.0.5/api/v1"), "apiBaseUrl")).toThrow(/https/);
    expect(() => assertTransport(new URL("ftp://127.0.0.1/"), "apiBaseUrl")).toThrow(/https/);
  });

  test("n8n: http is also accepted for a private IP literal, never for a public name", () => {
    expect(normalizeBaseUrl("http://127.0.0.1:5678/")).toBe("http://127.0.0.1:5678");
    expect(() => normalizeBaseUrl("http://10.0.0.5:5678")).not.toThrow();
    expect(() => normalizeBaseUrl("http://[fd00::5]:5678")).not.toThrow();
    expect(() => normalizeBaseUrl("https://n8n.example.com")).not.toThrow();
    expect(() => normalizeBaseUrl("http://n8n.example.com")).toThrow(/https/);
    expect(() => normalizeBaseUrl("http://8.8.8.8:5678")).toThrow(/https/);
  });
});

describe("isCronExpression", () => {
  test("plain 5- and 6-field cron expressions are accepted", () => {
    for (const c of ["*/15 * * * *", "0 0 * * * *", "0 9 * * MON-FRI", "0 0 1 JAN,JUL *", "30 2 * * 1-5"]) {
      expect(isCronExpression(c)).toBe(true);
    }
  });

  test("expressions, wrong field counts and unknown names are refused", () => {
    for (const c of ["={{1}}", "* * * *", "0 9 * * FOO", "* * * * * * *", "", "0 9 * * MON; rm", "{{ $json.x }} * * * *"]) {
      expect(isCronExpression(c)).toBe(false);
    }
  });
});
