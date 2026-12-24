import { describe, expect, it } from "vitest";
import { canSetStatus, statusAfterMessage, ticketRef } from "./support.js";
import { hasPermission, permissionsForRoles } from "./admin-roles.js";

describe("support tickets", () => {
  it("makes a short uppercase reference", () => {
    expect(ticketRef("a1b2c3d4e5f6g7h8")).toBe("E5F6G7H8".slice(-6));
    expect(ticketRef("abc-def-123456")).toMatch(/^[A-Z0-9]{6}$/);
  });

  it("customer and staff replies move the ticket between queues", () => {
    expect(statusAfterMessage("staff", "open")).toBe("pending_customer");
    expect(statusAfterMessage("customer", "pending_customer")).toBe("open");
    expect(statusAfterMessage("customer", "resolved")).toBe("open"); // a reply reopens it
    expect(statusAfterMessage("staff", "closed")).toBe("closed"); // staff note on a closed ticket stays closed
  });

  it("customers can close their open requests but never reopen a finished one", () => {
    expect(canSetStatus("customer", "open", "closed")).toBe(true);
    // Resolved and closed requests are finished for the customer: no reopening, no closing again.
    expect(canSetStatus("customer", "resolved", "open")).toBe(false);
    expect(canSetStatus("customer", "closed", "open")).toBe(false);
    expect(canSetStatus("customer", "resolved", "closed")).toBe(false);
    expect(canSetStatus("customer", "pending_customer", "closed")).toBe(true);
    expect(canSetStatus("customer", "open", "resolved")).toBe(false); // only staff resolve
    expect(canSetStatus("customer", "open", "pending_customer")).toBe(false);
    expect(canSetStatus("customer", "closed", "closed")).toBe(false);
  });

  it("staff can resolve, close and reopen", () => {
    expect(canSetStatus("staff", "open", "resolved")).toBe(true);
    expect(canSetStatus("staff", "pending_customer", "closed")).toBe(true);
    expect(canSetStatus("staff", "closed", "open")).toBe(true);
    expect(canSetStatus("staff", "closed", "resolved")).toBe(false);
  });

  it("the inbox is routed to the right roles", () => {
    const canRead = (r: string) => hasPermission(permissionsForRoles([r]), "support:read");
    const canWrite = (r: string) => hasPermission(permissionsForRoles([r]), "support:write");
    expect(canWrite("CUSTOMER_SUPPORT_ADMIN")).toBe(true);
    expect(canWrite("BILLING_FINANCE_ADMIN")).toBe(true); // billing questions
    expect(canWrite("SUPER_ADMIN")).toBe(true);
    expect(canRead("TECHNICAL_ADMIN") && !canWrite("TECHNICAL_ADMIN")).toBe(true); // can read bug reports, not reply
    expect(canRead("ANALYTICS_ADMIN")).toBe(false); // no customer conversations
  });
});
