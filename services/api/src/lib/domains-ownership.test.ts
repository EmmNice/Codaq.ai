import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => {
  process.env.TABLE_NAME = "test";
  process.env.ROUTING_ENDPOINT = "routing.example.net";
  return { txt: [] as string[][], tenants: 0 };
});

vi.mock("node:dns/promises", () => ({
  resolveCname: async () => ["routing.example.net"],
  resolve4: async () => [],
  resolveTxt: async () => m.txt,
}));
vi.mock("@aws-sdk/client-cloudfront", async (orig) => ({
  ...(await orig<typeof import("@aws-sdk/client-cloudfront")>()),
  CloudFrontClient: class {
    async send() {
      m.tenants++;
      return { DistributionTenant: { Id: "t1" } };
    }
  },
}));
vi.mock("./db.js", async (orig) => ({
  ...(await orig<typeof import("./db.js")>()),
  ddb: { send: async () => ({ Item: { domain: "shop.example.com", projectId: "p1", slug: "shop" } }) },
}));
vi.mock("./env.js", () => ({ env: { tableName: "test", stage: "dev", required: (k: string) => process.env[k] ?? "x" } }));

const { getDomain, ownershipRecord } = await import("./domains.js");

describe("custom domain ownership", () => {
  beforeEach(() => {
    m.txt = [];
    m.tenants = 0;
  });

  it("isn't connected by a CNAME alone, or by another project's record", async () => {
    for (const txt of [[], [[ownershipRecord("other", "shop.example.com").value]]]) {
      m.txt = txt;
      const d = await getDomain("p1");
      expect(d?.status).toBe("dns_needed");
      expect(d?.verify?.name).toBe("_codaq.shop.example.com");
    }
    expect(m.tenants).toBe(0);
  });

  it("is connected once this project's record is there, even split into chunks", async () => {
    const value = ownershipRecord("p1", "shop.example.com").value;
    m.txt = [[value.slice(0, 10), value.slice(10)]];
    expect((await getDomain("p1"))?.status).toBe("certificate_pending");
    expect(m.tenants).toBe(1);
  });
});
