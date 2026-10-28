import { describe, expect, it } from "vitest";
import { serverRoutes, unfinishedWork, unservedApiCalls } from "./consistency.js";

describe("unfinished work", () => {
  it("flags new 'coming soon' screens and TODOs, not input placeholders or old lines", () => {
    const before = { "src/Old.jsx": "// TODO: old note\n" };
    const after = {
      "src/Old.jsx": "// TODO: old note\n",
      "src/pages/Admin.jsx": '<p>Doctor management coming soon</p>\n<input placeholder="Search doctors" />\n// TODO wire the stats',
    };
    const out = unfinishedWork(before, after, ["src/Old.jsx", "src/pages/Admin.jsx"]);
    expect(out).toEqual(["src/pages/Admin.jsx:1: <p>Doctor management coming soon</p>", "src/pages/Admin.jsx:3: // TODO wire the stats"]);
  });
});

describe("front-end calls the server doesn't serve", () => {
  const server = {
    "server/index.js": 'const app = express();\napp.use("/api/bookings", bookings);\napp.get("/api/health", h);\napp.get("/api/catalog", h);',
    "server/routes/bookings.js": 'router.post("/", create);\nrouter.get("/:code", get);\nrouter.post("/:code/cancel", cancel);',
  };
  it("reads mounted routers", () => {
    expect(serverRoutes(server)).toEqual(expect.arrayContaining(["/api/bookings/:code", "/api/bookings/:code/cancel", "/api/health"]));
  });
  it("accepts calls with template params and reports missing ones", () => {
    const files = {
      ...server,
      "src/lib/api.js": 'fetch(`/api/bookings/${code}`); fetch(`/api/bookings/${code}/cancel`, {method:"POST"}); fetch("/api/catalog"); fetch("/api/payments/demo/" + ref); fetch(`/api/admin/stats`);',
      "src/demo/mock.js": 'fetch("/api/anything")',
    };
    expect(unservedApiCalls(files)).toEqual(["src/lib/api.js calls /api/payments/demo", "src/lib/api.js calls /api/admin/stats"]);
  });
  it("doesn't check apps without their own API server", () => {
    expect(unservedApiCalls({ "src/App.jsx": 'fetch("/api/whatever")' })).toEqual([]);
  });
});
