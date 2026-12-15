import { describe, expect, it } from "vitest";
import {
  buildDepartmentTree, nameFromUsername, normalizeIdentity, parentOptions, productiveShare, subtreeIds,
  validateCategoryKey, validateEmployeeInput,
} from "@/lib/org";

const depts = [
  { id: "eng", name: "Engineering", parent_id: null },
  { id: "be", name: "Backend", parent_id: "eng" },
  { id: "db", name: "Databases", parent_id: "be" },
  { id: "fe", name: "Frontend", parent_id: "eng" },
  { id: "sales", name: "Sales", parent_id: null },
  { id: "orphan", name: "Orphan", parent_id: "deleted-parent" },
];

describe("buildDepartmentTree", () => {
  it("orders depth-first by name with depth and path", () => {
    const rows = buildDepartmentTree(depts);
    expect(rows.map((r) => `${r.depth}:${r.name}`)).toEqual([
      "0:Engineering", "1:Backend", "2:Databases", "1:Frontend", "0:Orphan", "0:Sales",
    ]);
    expect(rows.find((r) => r.id === "db")?.path).toBe("Engineering / Backend / Databases");
  });
  it("treats a missing parent as a root", () => {
    expect(buildDepartmentTree(depts).find((r) => r.id === "orphan")?.depth).toBe(0);
  });
  it("never drops rows caught in a cycle", () => {
    const cyc = [{ id: "a", name: "A", parent_id: "b" }, { id: "b", name: "B", parent_id: "a" }];
    expect(buildDepartmentTree(cyc).map((r) => r.id).sort()).toEqual(["a", "b"]);
  });
  it("handles an empty list", () => {
    expect(buildDepartmentTree([])).toEqual([]);
  });
});

describe("subtreeIds / parentOptions", () => {
  it("collects all descendants", () => {
    expect([...subtreeIds(depts, "eng")].sort()).toEqual(["be", "db", "eng", "fe"]);
    expect([...subtreeIds(depts, "sales")]).toEqual(["sales"]);
  });
  it("excludes the department and its descendants as parents", () => {
    expect(parentOptions(depts, "be").map((d) => d.id).sort()).toEqual(["eng", "fe", "orphan", "sales"]);
    expect(parentOptions(depts, null)).toHaveLength(depts.length);
  });
});

describe("identities", () => {
  it("normalises and bounds identity values", () => {
    expect(normalizeIdentity("  CORP\\Alice ")).toBe("corp\\alice");
    expect(normalizeIdentity("   ")).toBeNull();
    expect(normalizeIdentity("x".repeat(257))).toBeNull();
  });
  it("derives a display name from a domain username", () => {
    expect(nameFromUsername("CORP\\alice")).toBe("alice");
    expect(nameFromUsername("bob")).toBe("bob");
    expect(nameFromUsername("CORP\\")).toBe("CORP\\");
  });
});

describe("validation", () => {
  it("validates employee input", () => {
    expect(validateEmployeeInput({ fullName: "Alice", email: "", title: "" })).toBeNull();
    expect(validateEmployeeInput({ fullName: " ", email: "", title: "" })).toMatch(/Name/);
    expect(validateEmployeeInput({ fullName: "A", email: "not-an-email", title: "" })).toMatch(/Email/);
    expect(validateEmployeeInput({ fullName: "A", email: "a@b.co", title: "t".repeat(129) })).toMatch(/Title/);
  });
  it("validates category keys like the database", () => {
    expect(validateCategoryKey("ai_platforms")).toBeNull();
    expect(validateCategoryKey("Bad Key")).not.toBeNull();
    expect(validateCategoryKey("")).not.toBeNull();
  });
});

describe("productiveShare", () => {
  it("returns one-decimal percentage and null without activity", () => {
    expect(productiveShare({ active_seconds: 3840, productive_seconds: 1200, unproductive_seconds: 600 })).toBe(31.3);
    expect(productiveShare({ active_seconds: 0, productive_seconds: 0, unproductive_seconds: 0 })).toBeNull();
    expect(productiveShare(undefined)).toBeNull();
  });
});
