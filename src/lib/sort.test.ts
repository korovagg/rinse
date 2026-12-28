import { describe, expect, it } from "vitest";

import { applyDirection, compareText, nextSort } from "./sort";

describe("nextSort", () => {
  it("starts ascending for a column that is not active", () => {
    expect(nextSort(null, "name")).toEqual({ key: "name", direction: "asc" });
    expect(nextSort({ key: "location", direction: "desc" }, "name")).toEqual({
      key: "name",
      direction: "asc",
    });
  });

  it("uses the given initial direction for numeric or date columns", () => {
    expect(nextSort(null, "size", "desc")).toEqual({ key: "size", direction: "desc" });
    expect(nextSort({ key: "name", direction: "asc" }, "modified", "desc")).toEqual({
      key: "modified",
      direction: "desc",
    });
  });

  it("flips the direction when the active column is clicked again", () => {
    expect(nextSort({ key: "size", direction: "desc" }, "size", "desc")).toEqual({
      key: "size",
      direction: "asc",
    });
    expect(nextSort({ key: "size", direction: "asc" }, "size", "desc")).toEqual({
      key: "size",
      direction: "desc",
    });
  });
});

describe("compareText", () => {
  it("compares case-insensitively and in natural numeric order", () => {
    expect(compareText("alpha", "Beta")).toBeLessThan(0);
    expect(compareText("Beta", "beta")).toBe(0);
    expect(compareText("file 2", "file 10")).toBeLessThan(0);
    expect(compareText(undefined, "a")).toBeLessThan(0);
  });
});

describe("applyDirection", () => {
  it("negates the comparison for descending order", () => {
    expect(applyDirection(-1, "asc")).toBe(-1);
    expect(applyDirection(-1, "desc")).toBe(1);
    expect(applyDirection(0, "desc")).toBe(0);
  });
});
