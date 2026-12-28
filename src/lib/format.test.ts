import { describe, expect, it } from "vitest";

import { formatBytes, formatCount, formatThreshold, formatTimestamp, percentOf } from "./format";

describe("formatBytes", () => {
  it("formats bytes with binary units and locale digits", () => {
    expect(formatBytes(0, "en")).toBe("0 B");
    expect(formatBytes(1024, "en")).toBe("1 KB");
    expect(formatBytes(1536, "en")).toBe("1.5 KB");
    expect(formatBytes(1536, "ru")).toBe("1,5 KB");
    expect(formatBytes(1024 * 1024 * 1024 * 2.5, "en")).toBe("2.5 GB");
  });

  it("returns a dash for missing or invalid values", () => {
    expect(formatBytes(null, "en")).toBe("—");
    expect(formatBytes(undefined, "en")).toBe("—");
    expect(formatBytes(-5, "en")).toBe("—");
    expect(formatBytes(Number.NaN, "en")).toBe("—");
  });
});

describe("formatThreshold", () => {
  it("uses MB below 1000 and GB for multiples of 1000", () => {
    expect(formatThreshold(50)).toBe("50 MB");
    expect(formatThreshold(100)).toBe("100 MB");
    expect(formatThreshold(500)).toBe("500 MB");
    expect(formatThreshold(1000)).toBe("1 GB");
  });
});

describe("formatCount and percentOf", () => {
  it("groups digits and clamps percentages", () => {
    expect(formatCount(12345, "en")).toBe("12,345");
    expect(percentOf(5, 10)).toBe(50);
    expect(percentOf(20, 10)).toBe(100);
    expect(percentOf(-1, 10)).toBe(0);
    expect(percentOf(1, 0)).toBe(0);
  });
});

describe("formatTimestamp", () => {
  it("keeps unparseable values untouched", () => {
    expect(formatTimestamp("not a date", "en")).toBe("not a date");
    expect(formatTimestamp("2026-12-28T12:00:00Z", "en").length).toBeGreaterThan(4);
  });
});
