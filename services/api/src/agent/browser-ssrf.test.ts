import { describe, expect, it } from "vitest";
import { isBlockedDestination } from "./browser-check.js";

describe("browser-check SSRF filter (C1)", () => {
  it("blocks cloud metadata, the Lambda runtime API, loopback and private ranges", () => {
    for (const u of [
      "http://169.254.169.254/latest/meta-data/",
      "http://169.254.170.2/v2/credentials",
      "http://127.0.0.1:9001/2018-06-01/runtime/invocation/next",
      "http://localhost:8080/",
      "http://[::1]/",
      "http://10.0.0.5/",
      "http://192.168.1.1/",
      "http://172.16.0.9/",
      "http://metadata.google.internal/",
      "ftp://example.com/x",
      "file:///etc/passwd",
    ]) {
      expect(isBlockedDestination(u), u).toBe(true);
    }
  });

  it("allows public hosts and the preview's own module/data URLs", () => {
    for (const u of [
      "https://esm.sh/react@18.3.1",
      "https://cdn.jsdelivr.net/x",
      "https://picsum.photos/seed/x/800/600",
      "https://example.com/",
      "http://172.32.0.1/", // just outside the private 172.16/12 range
      "data:text/javascript;base64,Zm9v",
      "about:blank",
    ]) {
      expect(isBlockedDestination(u), u).toBe(false);
    }
  });
});

describe("SSRF guard: other notations", () => {
  it("blocks IPv4-mapped IPv6, unspecified, CGNAT and .internal names", async () => {
    const { isBlockedDestination, isPrivateAddress } = await import("./browser-check.js");
    for (const u of ["http://[::ffff:127.0.0.1]:9001/", "http://[::ffff:7f00:1]/", "http://[::ffff:a9fe:a9fe]/latest/meta-data", "http://[::]/", "http://100.64.0.1/", "http://metadata.ec2.internal/", "http://[fd00::1]/"]) {
      expect(isBlockedDestination(u), u).toBe(true);
    }
    for (const u of ["https://esm.sh/react", "https://fcbarcelona.com/", "https://fd-cdn.example.com/x.js", "https://[2606:4700::1111]/"]) {
      expect(isBlockedDestination(u), u).toBe(false);
    }
    expect(isPrivateAddress("10.1.2.3")).toBe(true);
    expect(isPrivateAddress("8.8.8.8")).toBe(false);
  });
  it("blocks a hostname that resolves to a private address", async () => {
    const { resolvesPrivate } = await import("./browser-check.js");
    expect(await resolvesPrivate("localhost")).toBe(true);
  });
});
