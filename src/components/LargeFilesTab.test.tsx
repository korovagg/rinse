import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/ipc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/ipc")>();
  return {
    ...actual,
    scanLargeFiles: vi.fn(),
    cancelLargeScan: vi.fn(async () => {}),
    deleteLargeFiles: vi.fn(),
    revealPath: vi.fn(async () => {}),
    onEvent: vi.fn(async () => () => {}),
  };
});

import i18n from "../i18n";
import {
  deleteLargeFiles,
  revealPath,
  scanLargeFiles,
  type LargeDeleteSummary,
  type LargeScanResult,
} from "../lib/ipc";
import { LargeFilesTab } from "./LargeFilesTab";

const GB = 1024 * 1024 * 1024;
const moviePath = "C:\\Users\\me\\Videos\\movie.mkv";
const isoPath = "C:\\Users\\me\\Downloads\\image.iso";

const scanResult: LargeScanResult = {
  files: [
    { path: moviePath, sizeBytes: 3 * GB, modified: "2026-12-01T10:00:00Z" },
    { path: isoPath, sizeBytes: 700 * 1024 * 1024, modified: null },
  ],
  totalFound: 2,
  totalBytes: 3 * GB + 700 * 1024 * 1024,
  scannedFiles: 1234,
  truncated: false,
};

function renderTab(overrides: Partial<React.ComponentProps<typeof LargeFilesTab>> = {}) {
  const props: React.ComponentProps<typeof LargeFilesTab> = {
    thresholdMb: 100,
    exclusions: ["c:\\keep"],
    busy: false,
    onThresholdChange: vi.fn(),
    onBusyChange: vi.fn(),
    ...overrides,
  };
  return { ...render(<LargeFilesTab {...props} />), props };
}

describe("LargeFilesTab", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
    vi.mocked(scanLargeFiles).mockReset();
    vi.mocked(deleteLargeFiles).mockReset();
    vi.mocked(revealPath).mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it("scans with the threshold and exclusions, then lists the found files", async () => {
    const user = userEvent.setup();
    vi.mocked(scanLargeFiles).mockResolvedValue(scanResult);
    const { props } = renderTab();

    expect(screen.getByText("Find large files", { selector: ".state-title" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Find large files" }));

    expect(scanLargeFiles).toHaveBeenCalledWith(100, ["c:\\keep"]);
    expect(await screen.findByText("movie.mkv")).toBeInTheDocument();
    expect(screen.getByText("image.iso")).toBeInTheDocument();
    expect(screen.getByText("3 GB")).toBeInTheDocument();
    expect(screen.getByText("Files found: 2 · total 3.68 GB")).toBeInTheDocument();
    expect(props.onBusyChange).toHaveBeenCalledWith(true, true);
    await waitFor(() => expect(props.onBusyChange).toHaveBeenLastCalledWith(false, false));

    await user.click(screen.getAllByRole("button", { name: "Show in Explorer" })[0]);
    expect(revealPath).toHaveBeenCalledWith(moviePath);
  });

  it("moves the selected files to the Recycle Bin after confirmation", async () => {
    const user = userEvent.setup();
    vi.mocked(scanLargeFiles).mockResolvedValue(scanResult);
    const summary: LargeDeleteSummary = {
      moved: [scanResult.files[0]],
      failed: [],
      movedBytes: 3 * GB,
    };
    vi.mocked(deleteLargeFiles).mockResolvedValue(summary);
    renderTab();

    await user.click(screen.getAllByRole("button", { name: "Find large files" })[0]);
    await screen.findByText("movie.mkv");

    const deleteButton = screen.getByRole("button", { name: "Move to Recycle Bin" });
    expect(deleteButton).toBeDisabled();

    await user.click(screen.getByRole("checkbox", { name: "Select movie.mkv" }));
    expect(screen.getByText("Selected: 1 · 3 GB")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Move to Recycle Bin (1)" }));

    expect(screen.getByRole("dialog", { name: "Move selected files to the Recycle Bin?" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Move to the Recycle Bin" }));

    expect(deleteLargeFiles).toHaveBeenCalledWith([moviePath], ["c:\\keep"]);
    expect(await screen.findByText(/Files moved to the Recycle Bin: 1 \(3 GB\)/)).toBeInTheDocument();
    expect(screen.queryByText("movie.mkv")).not.toBeInTheDocument();
    expect(screen.getByText("image.iso")).toBeInTheDocument();
  });

  it("reports files that could not be moved", async () => {
    const user = userEvent.setup();
    vi.mocked(scanLargeFiles).mockResolvedValue(scanResult);
    vi.mocked(deleteLargeFiles).mockResolvedValue({
      moved: [],
      movedBytes: 0,
      failed: [{ path: moviePath, error: { code: "delete_to_recycle_bin_failed" } }],
    });
    renderTab();

    await user.click(screen.getAllByRole("button", { name: "Find large files" })[0]);
    await screen.findByText("movie.mkv");
    await user.click(screen.getByRole("checkbox", { name: "Select movie.mkv" }));
    await user.click(screen.getByRole("button", { name: "Move to Recycle Bin (1)" }));
    await user.click(screen.getByRole("button", { name: "Move to the Recycle Bin" }));

    expect(await screen.findByText(/Could not move the file to the Recycle Bin/)).toBeInTheDocument();
    expect(screen.getByText("movie.mkv")).toBeInTheDocument();
  });

  it("shows an error banner when the scan fails and changes the threshold", async () => {
    const user = userEvent.setup();
    vi.mocked(scanLargeFiles).mockRejectedValue({ code: "large_scan_failed" });
    const { props } = renderTab();

    await user.selectOptions(screen.getByLabelText("Minimum size"), "500");
    expect(props.onThresholdChange).toHaveBeenCalledWith(500);

    await user.click(screen.getAllByRole("button", { name: "Find large files" })[0]);
    expect(await screen.findByText("The large file search failed.")).toBeInTheDocument();
  });

  it("sorts by file name, size and modification date from the column headers", async () => {
    const user = userEvent.setup();
    const sortResult: LargeScanResult = {
      files: [
        { path: "C:\\data\\b-file.bin", sizeBytes: 500, modified: "2026-03-01T10:00:00Z" },
        { path: "C:\\data\\c-file.bin", sizeBytes: 100, modified: "2026-01-01T10:00:00Z" },
        { path: "C:\\data\\a-file.bin", sizeBytes: 300, modified: null },
      ],
      totalFound: 3,
      totalBytes: 900,
      scannedFiles: 3,
      truncated: false,
    };
    vi.mocked(scanLargeFiles).mockResolvedValue(sortResult);
    renderTab();

    const rowNames = () =>
      Array.from(document.querySelectorAll(".large-table tbody .item-name")).map(
        (element) => element.textContent,
      );
    const ariaSort = (columnLabel: string) =>
      screen
        .getByRole("button", { name: `Sort by ${columnLabel}` })
        .closest("th")
        ?.getAttribute("aria-sort");

    await user.click(screen.getAllByRole("button", { name: "Find large files" })[0]);
    await screen.findByText("b-file.bin");
    // Default order: largest files first.
    expect(rowNames()).toEqual(["b-file.bin", "a-file.bin", "c-file.bin"]);
    expect(ariaSort("Size")).toBe("descending");

    // Name: ascending first, descending on the second click.
    await user.click(screen.getByRole("button", { name: "Sort by File" }));
    expect(rowNames()).toEqual(["a-file.bin", "b-file.bin", "c-file.bin"]);
    expect(ariaSort("File")).toBe("ascending");
    await user.click(screen.getByRole("button", { name: "Sort by File" }));
    expect(rowNames()).toEqual(["c-file.bin", "b-file.bin", "a-file.bin"]);
    expect(ariaSort("File")).toBe("descending");

    // Size: largest first on the first click, smallest first on the second.
    await user.click(screen.getByRole("button", { name: "Sort by Size" }));
    expect(rowNames()).toEqual(["b-file.bin", "a-file.bin", "c-file.bin"]);
    expect(ariaSort("Size")).toBe("descending");
    await user.click(screen.getByRole("button", { name: "Sort by Size" }));
    expect(rowNames()).toEqual(["c-file.bin", "a-file.bin", "b-file.bin"]);
    expect(ariaSort("Size")).toBe("ascending");

    // Modified: newest first, files without a date always last.
    await user.click(screen.getByRole("button", { name: "Sort by Modified" }));
    expect(rowNames()).toEqual(["b-file.bin", "c-file.bin", "a-file.bin"]);
    expect(ariaSort("Modified")).toBe("descending");
    await user.click(screen.getByRole("button", { name: "Sort by Modified" }));
    expect(rowNames()).toEqual(["c-file.bin", "b-file.bin", "a-file.bin"]);
    expect(ariaSort("Modified")).toBe("ascending");
  });

  it("uses a real button for Show in Explorer", async () => {
    const user = userEvent.setup();
    vi.mocked(scanLargeFiles).mockResolvedValue(scanResult);
    renderTab();
    await user.click(screen.getAllByRole("button", { name: "Find large files" })[0]);
    await screen.findByText("movie.mkv");
    const reveal = screen.getAllByRole("button", { name: "Show in Explorer" })[0];
    expect(reveal).toHaveClass("btn");
    expect(reveal).toHaveAttribute("title", "Show in Explorer");
  });

  it("shows the empty result message when nothing is found", async () => {
    const user = userEvent.setup();
    vi.mocked(scanLargeFiles).mockResolvedValue({
      files: [],
      totalFound: 0,
      totalBytes: 0,
      scannedFiles: 10,
      truncated: false,
    });
    renderTab();

    await user.click(screen.getAllByRole("button", { name: "Find large files" })[0]);
    expect(await screen.findByText("No large files found")).toBeInTheDocument();
    expect(screen.getByText(/No files of 100 MB or larger/)).toBeInTheDocument();
  });
});
