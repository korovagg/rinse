import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import i18n from "../i18n";
import { SettingsDialog } from "./SettingsDialog";

function renderDialog(overrides: Partial<React.ComponentProps<typeof SettingsDialog>> = {}) {
  const props: React.ComponentProps<typeof SettingsDialog> = {
    open: true,
    theme: "system",
    language: "auto",
    autoScan: true,
    autoAppUpdates: true,
    backgroundChecks: true,
    backgroundIntervalHours: 3,
    autoClean: false,
    autoCleanCategories: ["user_temp", "browser_cache"],
    autostart: false,
    startMinimized: true,
    exclusions: ["c:\\temp\\keep"],
    onThemeChange: vi.fn(),
    onLanguageChange: vi.fn(),
    onAutoScanChange: vi.fn(),
    onAutoAppUpdatesChange: vi.fn(),
    onBackgroundChecksChange: vi.fn(),
    onBackgroundIntervalChange: vi.fn(),
    onAutoCleanChange: vi.fn(),
    onAutoCleanCategoriesChange: vi.fn(),
    onAutostartChange: vi.fn(),
    onStartMinimizedChange: vi.fn(),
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
    expect(props.onThemeChange).toHaveBeenCalledWith("dark");

    await user.selectOptions(screen.getByLabelText("Language"), "ru");
    expect(props.onLanguageChange).toHaveBeenCalledWith("ru");

    await user.selectOptions(screen.getByLabelText("Check interval"), "12");
    expect(props.onBackgroundIntervalChange).toHaveBeenCalledWith(12);
  });

  it("keeps auto-clean categories disabled until scheduled auto-clean is on", async () => {
    const user = userEvent.setup();
    const { props, rerender } = renderDialog();
    const browser = screen.getByRole("checkbox", { name: "Browser caches" });
    expect(browser).toBeDisabled();

    await user.click(screen.getByRole("switch", { name: /Clean safe user categories/ }));
    expect(props.onAutoCleanChange).toHaveBeenCalledWith(true);

    // Re-render with auto-clean enabled and another category set.
    rerender(
      <SettingsDialog
        {...props}
        autoClean
        autoCleanCategories={["user_temp", "browser_cache"]}
      />,
    );
    const browserEnabled = screen.getByRole("checkbox", { name: "Browser caches" });
    expect(browserEnabled).toBeEnabled();
    expect(browserEnabled).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /Recycle Bin/ })).not.toBeChecked();
    await user.click(browserEnabled);
    expect(props.onAutoCleanCategoriesChange).toHaveBeenCalledWith(["user_temp"]);
  });

  it("uses switches for boolean settings and responds to clicks on the visible track", async () => {
    const user = userEvent.setup();
    const { props } = renderDialog({
      autoAppUpdates: true,
      backgroundChecks: false,
      autostart: false,
    });

    const autoUpdates = screen.getByRole("switch", {
      name: "Check for Rinse updates automatically",
    });
    expect(autoUpdates).toHaveAttribute("aria-checked", "true");
    await user.click(autoUpdates);
    expect(props.onAutoAppUpdatesChange).toHaveBeenCalledWith(false);

    expect(screen.getByLabelText("Check interval")).toBeDisabled();
    const background = screen.getByRole("switch", {
      name: "Check for junk in the background",
    });
    const thumb = background.querySelector(".switch-thumb");
    expect(thumb).not.toBeNull();
    await user.click(thumb as Element);
    expect(props.onBackgroundChecksChange).toHaveBeenCalledWith(true);

    expect(screen.getByRole("switch", { name: "Start minimized to the tray" })).toBeDisabled();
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
    expect(screen.getByRole("alert")).toHaveTextContent("Enter an absolute folder path such as C:\\Folder.");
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
