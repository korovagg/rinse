import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import i18n from "../i18n";
import type { CategoryScan } from "../lib/ipc";
import { ConfirmCleanDialog } from "./ConfirmCleanDialog";

const userTemp: CategoryScan = {
  id: "user_temp",
  group: "user",
  requiresAdmin: false,
  defaultChecked: true,
  autoClean: true,
  bytes: 2048,
  files: 4,
  error: null,
};

const windowsOld: CategoryScan = {
  id: "windows_old",
  group: "advanced",
  requiresAdmin: true,
  defaultChecked: false,
  autoClean: false,
  bytes: 1024 * 1024,
  files: 100,
  error: null,
};

describe("ConfirmCleanDialog", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });

  afterEach(() => {
    cleanup();
  });

  it("renders nothing when closed or without items", () => {
    const { rerender } = render(
      <ConfirmCleanDialog open={false} items={[userTemp]} totalBytes={2048} onConfirm={vi.fn()} onCancel={vi.fn()} />,
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    rerender(<ConfirmCleanDialog open items={[]} totalBytes={0} onConfirm={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("lists categories, total and calls confirm or cancel", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(
      <ConfirmCleanDialog
        open
        items={[userTemp]}
        totalBytes={2048}
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    );

    expect(screen.getByRole("dialog", { name: "Clean selected categories?" })).toBeInTheDocument();
    expect(screen.getByText("Temporary files")).toBeInTheDocument();
    expect(screen.getByText("Total to free")).toBeInTheDocument();
    expect(screen.queryByText("Please note")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "Clean (1)" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);

    await user.keyboard("{Escape}");
    expect(onCancel).toHaveBeenCalledTimes(2);
  });

  it("shows warnings for advanced categories", () => {
    const onCancel = vi.fn();
    render(
      <ConfirmCleanDialog
        open
        items={[userTemp, windowsOld]}
        totalBytes={2048 + 1024 * 1024}
        onConfirm={vi.fn()}
        onCancel={onCancel}
      />,
    );
    expect(screen.getByText("Please note")).toBeInTheDocument();
    expect(screen.getByText(/Rolling back to the previous version of Windows/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Clean (2)" })).toBeInTheDocument();
  });
});
