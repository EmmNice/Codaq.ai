import { describe, expect, it } from "vitest";
import { FILE_WRITE_TOOLS, wantsNoFileChanges } from "./scope.js";

describe("read-only requests", () => {
  it.each([
    "Make a short narrated promo video for Lagos Loaves and give me the MP4 link. Don't change the app's files.",
    "List my Railway projects using my Railway token. Don't change my app.",
    "Do not modify any code, just tell me what this function does",
    "Review it read-only and list the problems",
    "Leave my app as it is and create a logo image",
    "Answer without changing anything",
    "No code changes please, explain the error",
  ])("is read-only: %s", (p) => expect(wantsNoFileChanges(p)).toBe(true));

  it.each([
    "Change the header colour to green",
    "Build an online store for my bakery",
    "Fix the checkout button, it doesn't work",
    "Don't forget to add a footer",
    "Make the app not change the price when the cart updates",
  ])("is not read-only: %s", (p) => expect(wantsNoFileChanges(p)).toBe(false));

  it("covers every tool that writes project files", () => {
    for (const t of ["write_file", "edit_file", "delete_file", "rename_file", "add_module", "use_template", "push_to_repo"]) expect(FILE_WRITE_TOOLS.has(t)).toBe(true);
  });
});

describe("read-only with an explicit docs file to write", () => {
  it("isn't read-only when the user names a notes/docs file to write", async () => {
    const { wantsNoFileChanges } = await import("./scope.js");
    expect(wantsNoFileChanges("Search the web for the Tailwind setup, then add a short 'Setup notes' section to the README.md. Don't change the app's code.")).toBe(false);
    expect(wantsNoFileChanges("Write docs/deploy.md explaining how to deploy. Don't touch the code.")).toBe(false);
    expect(wantsNoFileChanges("Make a narrated video about the app. Don't change the app's files.")).toBe(true);
    expect(wantsNoFileChanges("Read-only: tell me what the README says")).toBe(true);
  });
});
