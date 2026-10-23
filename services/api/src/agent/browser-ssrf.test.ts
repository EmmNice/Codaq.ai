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
