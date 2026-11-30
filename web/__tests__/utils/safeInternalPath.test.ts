import { safeInternalPath } from "@/utils/safeInternalPath";

describe("safeInternalPath", () => {
  it("rejects an absolute URL", () => {
    expect(safeInternalPath("https://evil.example/phish")).toBeUndefined();
  });

  it("rejects a protocol-relative path", () => {
    expect(safeInternalPath("//evil.example")).toBeUndefined();
  });

  it("keeps a same-site path", () => {
    expect(safeInternalPath("/share/doc-1?action=clone")).toBe("/share/doc-1?action=clone");
  });

  it("rejects a backslash path", () => {
    expect(safeInternalPath("/\\evil.example")).toBeUndefined();
  });
});
