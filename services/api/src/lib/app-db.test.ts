import { describe, expect, it } from "vitest";
import { bootstrapSql, DB_HELPER_JS, hashSecret } from "./app-db.js";

describe("app database", () => {
  it("bootstraps a login role confined to schema app, mapped to the broker role only", () => {
    const sql = bootstrapSql("arn:aws:iam::123456789012:role/codaq-lab-DbToken-Role");
    expect(sql).toContain("AWS IAM GRANT app TO 'arn:aws:iam::123456789012:role/codaq-lab-DbToken-Role'");
    expect(sql).toContain("ALTER ROLE app SET search_path = app");
    expect(sql.join(";")).not.toMatch(/public|SUPERUSER|admin/i);
  });

  it("refuses anything that isn't an IAM role ARN (no SQL injection through the ARN)", () => {
    expect(() => bootstrapSql("arn:aws:iam::123456789012:role/x'; DROP SCHEMA app; --")).toThrow();
  });

  it("stores only a hash of the secret", () => {
    expect(hashSecret("abc")).toMatch(/^[0-9a-f]{64}$/);
    expect(hashSecret("abc")).not.toContain("abc");
  });

  it("helper reads everything from the environment", () => {
    expect(DB_HELPER_JS).toContain("process.env.CODAQ_DB_HOST");
    expect(DB_HELPER_JS).not.toMatch(/dsql\.us-east-1\.on\.aws|AKIA/);
  });
});
