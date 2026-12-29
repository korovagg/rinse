import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/ipc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/ipc")>();
  return {
    ...actual,
    copyToClipboard: vi.fn(async () => {}),
  };
});

import i18n from "../i18n";
import { copyToClipboard } from "../lib/ipc";
import { DEFAULT_SETTINGS, type Settings } from "../lib/settings";
import { SettingsDialog } from "./SettingsDialog";

function renderDialog(overrides: Partial<React.ComponentProps<typeof SettingsDialog>> = {}) {
  const settings: Settings = {
    ...DEFAULT_SETTINGS,
    autoCleanCategories: ["user_temp", "browser_cache"],
    exclusions: ["c:\\temp\\keep"],
  };
  const props: React.ComponentProps<typeof SettingsDialog> = {
    open: true,
    settings,
    autostart: false,
    onSettingsChange: vi.fn(),
    onReplaceSettings: vi.fn(),
    onAutostartChange: vi.fn(),
    onAddExclusion: vi.fn(),
    onRemoveExclusion: vi.fn(),
    onClose: vi.fn(),
    ...overrides,
  };
  return { ...render(<SettingsDialog {...props} />), props };
}

describe("SettingsDialog", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
    vi.mocked(copyToClipboard).mockClear();
  });

  afterEach(() => {
    cleanup();
  });

  it("renders nothing when closed", () => {
    renderDialog({ open: false });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("changes theme, language and background interval", async () => {
    const user = userEvent.setup();
    const { props } = renderDialog();

    expect(screen.getByRole("dialog", { name: "Settings" })).toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: "Dark" }));
    expect(props.onSettingsChange).toHaveBeenCalledWith({ theme: "dark" });

    await user.selectOptions(screen.getByLabelText("Language"), "de");
    expect(props.onSettingsChange).toHaveBeenCalledWith({ language: "de" });

    await user.selectOptions(screen.getByLabelText("Check interval"), "12");
    expect(props.onSettingsChange).toHaveBeenCalledWith({ backgroundIntervalHours: 12 });
  });

  it("keeps auto-clean categories disabled until scheduled auto-clean is on", async () => {
    const user = userEvent.setup();
    const { props, rerender } = renderDialog();
    const browser = screen.getByRole("checkbox", { name: "Browser caches" });
    expect(browser).toBeDisabled();

    await user.click(screen.getByRole("switch", { name: /Clean safe user categories/ }));
    expect(props.onSettingsChange).toHaveBeenCalledWith({ autoClean: true });

    // Re-render with auto-clean enabled and another category set.
    rerender(
      <SettingsDialog
        {...props}
        settings={{
          ...props.settings,
          autoClean: true,
          autoCleanCategories: ["user_temp", "browser_cache"],
        }}
      />,
    );
    const browserEnabled = screen.getByRole("checkbox", { name: "Browser caches" });
    expect(browserEnabled).toBeEnabled();
    expect(browserEnabled).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /Recycle Bin/ })).not.toBeChecked();
    await user.click(browserEnabled);
    expect(props.onSettingsChange).toHaveBeenCalledWith({ autoCleanCategories: ["user_temp"] });
  });

  it("uses switches for boolean settings and responds to clicks on the visible track", async () => {
    const user = userEvent.setup();
    const { props } = renderDialog({
      settings: {
        ...DEFAULT_SETTINGS,
        autoAppUpdates: true,
        backgroundChecks: false,
      },
      autostart: false,
    });

    const autoUpdates = screen.getByRole("switch", {
      name: "Check for Rinse updates automatically",
    });
    expect(autoUpdates).toBeChecked();
    await user.click(autoUpdates);
    expect(props.onSettingsChange).toHaveBeenCalledWith({ autoAppUpdates: false });

    expect(screen.getByLabelText("Check interval")).toBeDisabled();
    const background = screen.getByRole("switch", {
      name: "Check for junk in the background",
    });
    const track = background.closest(".toggle")?.querySelector(".toggle-track");
    expect(track).not.toBeNull();
    await user.click(track as Element);
    expect(props.onSettingsChange).toHaveBeenCalledWith({ backgroundChecks: true });

    expect(screen.getByRole("switch", { name: "Start minimized to the tray" })).toBeDisabled();
    expect(screen.getByText(/Background checks run while Rinse is running/)).toBeInTheDocument();
  });

  it("copies settings as JSON and imports validated settings", async () => {
    const user = userEvent.setup();
    const { props } = renderDialog();

    await user.click(screen.getByRole("button", { name: "Copy settings" }));
    expect(copyToClipboard).toHaveBeenCalledWith(JSON.stringify(props.settings, null, 2));
    expect(await screen.findByText("Settings copied to clipboard.")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Import settings" }));
    const textarea = screen.getByLabelText("Settings JSON");
    await user.type(textarea, "not json");
    await user.click(screen.getByRole("button", { name: "Apply" }));
    expect(screen.getByRole("alert")).toHaveTextContent("That is not valid Rinse settings JSON.");
    expect(props.onReplaceSettings).not.toHaveBeenCalled();

    await user.clear(textarea);
    await user.click(textarea);
    await user.paste('{"theme":"dark","autoScan":false}');
    await user.click(screen.getByRole("button", { name: "Apply" }));
    expect(props.onReplaceSettings).toHaveBeenCalledWith({ theme: "dark", autoScan: false });
    expect(await screen.findByText("Settings imported.")).toBeInTheDocument();
  });

  it("adds valid exclusions, reports invalid ones and removes existing entries", async () => {
    const user = userEvent.setup();
    const { props } = renderDialog();
    const input = screen.getByPlaceholderText("C:\\Path\\to\\folder");

    expect(screen.getByText("c:\\temp\\keep")).toBeInTheDocument();

    await user.type(input, "C:/Games/Cache/");
    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(props.onAddExclusion).toHaveBeenCalledWith("c:\\games\\cache");
    expect(input).toHaveValue("");

    await user.type(input, "relative\\path");
    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Enter an absolute folder path such as C:\\Folder.",
    );
    expect(props.onAddExclusion).toHaveBeenCalledTimes(1);

    await user.clear(input);
    await user.type(input, "C:\\");
    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(screen.getByRole("alert")).toHaveTextContent("A drive root cannot be excluded.");

    await user.clear(input);
    await user.type(input, "c:\\TEMP\\keep");
    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(screen.getByRole("alert")).toHaveTextContent("This folder is already excluded.");

    await user.click(screen.getByRole("button", { name: "Remove exclusion c:\\temp\\keep" }));
    expect(props.onRemoveExclusion).toHaveBeenCalledWith("c:\\temp\\keep");
  });

  it("closes on Escape", async () => {
    const user = userEvent.setup();
    const { props } = renderDialog();
    await user.keyboard("{Escape}");
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });
});
