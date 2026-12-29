import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import i18n from "../i18n";
import type { CategoryScan, RowState } from "../lib/ipc";
import { CleanTable } from "./CleanTable";

const userScans: CategoryScan[] = [
  {
    id: "user_temp",
    group: "user",
    requiresAdmin: false,
    defaultChecked: true,
    autoClean: true,
    bytes: 2048,
    files: 4,
    error: null,
  },
  {
    id: "browser_cache",
    group: "user",
    requiresAdmin: false,
    defaultChecked: true,
    autoClean: true,
    bytes: 0,
    files: 0,
    error: null,
  },
  {
    id: "recycle_bin",
    group: "user",
    requiresAdmin: false,
    defaultChecked: true,
    autoClean: false,
    bytes: 1024,
    files: 2,
    error: null,
  },
];

const systemScans: CategoryScan[] = [
  {
    id: "windows_temp",
    group: "system",
    requiresAdmin: true,
    defaultChecked: true,
    autoClean: false,
    bytes: 4096,
    files: 8,
    error: null,
  },
  {
    id: "prefetch",
    group: "advanced",
    requiresAdmin: true,
    defaultChecked: false,
    autoClean: false,
    bytes: 512,
    files: 1,
    error: null,
  },
];

function renderTable(overrides: Partial<React.ComponentProps<typeof CleanTable>> = {}) {
  const props: React.ComponentProps<typeof CleanTable> = {
    userScans,
    systemScans: null,
    scanningKind: null,
    scanningCategories: [],
    selected: new Set(["user_temp", "recycle_bin"]),
    rowStates: {},
    busy: false,
    onToggle: vi.fn(),
    onToggleMany: vi.fn(),
    onScanSystem: vi.fn(),
    ...overrides,
  };
  return { ...render(<CleanTable {...props} />), props };
}

describe("CleanTable", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });

  afterEach(() => {
    cleanup();
  });

  it("renders user categories with sizes, files and selection", async () => {
    const user = userEvent.setup();
    const { props } = renderTable();

    expect(screen.getByText("Temporary files")).toBeInTheDocument();
    expect(screen.getByText("2 KB")).toBeInTheDocument();
    expect(screen.getByText("Files: 4")).toBeInTheDocument();
    expect(screen.getByText("Browser caches")).toBeInTheDocument();

    const temp = screen.getByRole("checkbox", { name: "Select Temporary files" });
    expect(temp).toBeChecked();
    const browser = screen.getByRole("checkbox", { name: "Select Browser caches" });
    expect(browser).toBeDisabled();
    const recycle = screen.getByRole("checkbox", { name: "Select Recycle Bin" });
    expect(recycle).toBeChecked();

    await user.click(recycle);
    expect(props.onToggle).toHaveBeenCalledWith("recycle_bin");
    // The section "select all" checkbox toggles every selectable user category.
    await user.click(screen.getByRole("checkbox", { name: "Select all in User files" }));
    expect(props.onToggleMany).toHaveBeenCalledWith(["user_temp", "recycle_bin"], false);
  });

  it("asks to check system categories before they are measured", async () => {
    const user = userEvent.setup();
    const { props } = renderTable();
    const button = screen.getByRole("button", { name: "Check system categories" });
    expect(screen.getByText(/need administrator approval/)).toBeInTheDocument();
    await user.click(button);
    expect(props.onScanSystem).toHaveBeenCalledTimes(1);
  });

  it("shows system and advanced sections once measured", async () => {
    const user = userEvent.setup();
    const { props } = renderTable({ systemScans });

    expect(screen.getByText("Windows", { selector: ".section-title" })).toBeInTheDocument();
    expect(screen.getByText("System temporary files")).toBeInTheDocument();
    expect(screen.getByText("4 KB")).toBeInTheDocument();
    expect(screen.getByText("Prefetch data")).toBeInTheDocument();
    expect(screen.getByText("512 B")).toBeInTheDocument();
    const prefetch = screen.getByRole("checkbox", { name: "Select Prefetch data" });
    expect(prefetch).not.toBeChecked();

    await user.click(screen.getByRole("button", { name: "Re-check" }));
    expect(props.onScanSystem).toHaveBeenCalledTimes(1);
  });

  it("shows cleaning progress, results, cancellation and errors per row", () => {
    const rowStates: Record<string, RowState> = {
      user_temp: {
        result: {
          id: "user_temp",
          status: "done",
          freedBytes: 2048,
          deletedFiles: 4,
          skippedFiles: 0,
          error: null,
        },
      },
      recycle_bin: {
        result: {
          id: "recycle_bin",
          status: "failed",
          freedBytes: 0,
          deletedFiles: 0,
          skippedFiles: 0,
          error: { code: "recycle_bin_failed" },
        },
      },
      browser_cache: {
        result: {
          id: "browser_cache",
          status: "cancelled",
          freedBytes: 0,
          deletedFiles: 0,
          skippedFiles: 0,
          error: null,
        },
      },
    };
    renderTable({
      rowStates,
      busy: true,
      scanningCategories: ["windows_temp"],
      systemScans,
    });

    expect(screen.getByText("Cleaned · 2 KB")).toBeInTheDocument();
    expect(screen.getByText("Failed")).toBeInTheDocument();
    expect(screen.getByText("Could not empty the Recycle Bin.")).toBeInTheDocument();
    expect(screen.getByText("Cancelled")).toBeInTheDocument();
    expect(screen.getByText("Scanning…")).toBeInTheDocument();
  });

  it("shows an active cleaning progress row", () => {
    renderTable({
      rowStates: { browser_cache: { phase: "cleaning" } },
    });
    expect(screen.getByText("Cleaning…")).toBeInTheDocument();
  });
});
