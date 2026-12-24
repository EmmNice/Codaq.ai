import { describe, expect, it, vi } from "vitest";
import { gitBlobSha, pushChanges, SAFE_BRANCH } from "./push.js";

describe("repository push", () => {
  it("computes git blob ids exactly like git (unchanged files aren't re-uploaded)", () => {
    // `printf 'hello\n' | git hash-object --stdin`
    expect(gitBlobSha("hello\n")).toBe("ce013625030ba8dba906f756967f9e9ca394464a");
    expect(gitBlobSha("")).toBe("e69de29bb2d1d6434b8b29ae775ad8c2e48c5391");
  });

  it("only ever pushes to Codaq's own branch, never the base branch", async () => {
    expect(SAFE_BRANCH.test("codaq/my-shop")).toBe(true);
    for (const b of ["main", "master", "codaq", "feature/x", "codaq/../main", "codaq/ space"]) expect(SAFE_BRANCH.test(b) && !b.includes("..") && !b.includes(" ")).toBe(false);
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    await expect(pushChanges({ host: "github", token: "t", repo: "o/r", baseBranch: "main", branch: "main", files: {}, deleted: [], message: "m", title: "t", description: "d" })).rejects.toThrow(/codaq\//);
    await expect(pushChanges({ host: "github", token: "t", repo: "o/r", baseBranch: "codaq/x", branch: "codaq/x", files: {}, deleted: [], message: "m", title: "t", description: "d" })).rejects.toThrow();
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});
