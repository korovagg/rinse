import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/ipc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/ipc")>();
  return {
    ...actual,
    listStartup: vi.fn(),
    setStartupEnabled: vi.fn(),
  };
});

import i18n from "../i18n";
import { listStartup, setStartupEnabled, type StartupEntry } from "../lib/ipc";
import { StartupTab } from "./StartupTab";

const entries: StartupEntry[] = [
  {
    source: "hkcu_run",
    name: "OneDrive",
    command: '"C:\\Users\\me\\AppData\\Local\\Microsoft\\OneDrive\\OneDrive.exe" /background',
    enabled: true,
    executable: "C:\\Users\\me\\AppData\\Local\\Microsoft\\OneDrive\\OneDrive.exe",
  },
  {
    source: "hklm_run",
    name: "Updater",
    command: '"C:\\Program Files\\Updater\\updater.exe" --silent',
    enabled: true,
    executable: "C:\\Program Files\\Updater\\updater.exe",
  },
  {
    source: "user_startup_folder",
    name: "notes.lnk",
    command: "C:\\Users\\me\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup\\notes.lnk",
    enabled: false,
  },
];

function renderTab() {
  const props = { busy: false, onBusyChange: vi.fn() };
  return { ...render(<StartupTab {...props} />), props };
}

describe("StartupTab", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
    vi.mocked(listStartup).mockReset();
    vi.mocked(setStartupEnabled).mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it("lists startup entries with their locations and states", async () => {
    vi.mocked(listStartup).mockResolvedValue(entries);
    const { props } = renderTab();

    expect(await screen.findByText("OneDrive")).toBeInTheDocument();
    expect(screen.getByText("Updater")).toBeInTheDocument();
    expect(screen.getByText("notes.lnk")).toBeInTheDocument();
    expect(screen.getByText("Current user · registry")).toBeInTheDocument();
    expect(screen.getByText("All users · registry")).toBeInTheDocument();
    expect(screen.getByText("Current user · Startup folder")).toBeInTheDocument();
    expect(screen.getByText(/Rinse does not delete startup entries/)).toBeInTheDocument();

    const oneDrive = screen.getByRole("switch", { name: "Enable or disable OneDrive" });
    expect(oneDrive).toHaveAttribute("aria-checked", "true");
    const notes = screen.getByRole("switch", { name: "Enable or disable notes.lnk" });
    expect(notes).toHaveAttribute("aria-checked", "false");
    await waitFor(() => expect(props.onBusyChange).toHaveBeenLastCalledWith(false));
  });

  it("toggles a user entry and a machine-wide entry", async () => {
    const user = userEvent.setup();
    vi.mocked(listStartup).mockResolvedValue(entries);
    vi.mocked(setStartupEnabled).mockResolvedValue(undefined);
    renderTab();

    const oneDrive = await screen.findByRole("switch", { name: "Enable or disable OneDrive" });
    await user.click(oneDrive);
    expect(setStartupEnabled).toHaveBeenCalledWith("hkcu_run", "OneDrive", false);
    await waitFor(() => expect(oneDrive).toHaveAttribute("aria-checked", "false"));

    const updater = screen.getByRole("switch", { name: "Enable or disable Updater" });
    await user.click(updater);
    expect(setStartupEnabled).toHaveBeenLastCalledWith("hklm_run", "Updater", false);
    await waitFor(() => expect(updater).toHaveAttribute("aria-checked", "false"));

    await user.click(updater);
    expect(setStartupEnabled).toHaveBeenLastCalledWith("hklm_run", "Updater", true);
    await waitFor(() => expect(updater).toHaveAttribute("aria-checked", "true"));
  });

  it("keeps the switch unchanged and explains when the change fails", async () => {
    const user = userEvent.setup();
    vi.mocked(listStartup).mockResolvedValue(entries);
    vi.mocked(setStartupEnabled).mockRejectedValue({ code: "elevation_cancelled" });
    renderTab();

    const updater = await screen.findByRole("switch", { name: "Enable or disable Updater" });
    await user.click(updater);
    expect(await screen.findByText("Administrator approval is required to continue.")).toBeInTheDocument();
    expect(updater).toHaveAttribute("aria-checked", "true");
  });

  it("sorts by name, location and state from the column headers", async () => {
    const user = userEvent.setup();
    vi.mocked(listStartup).mockResolvedValue(entries);
    renderTab();
    await screen.findByText("OneDrive");

    const switchNames = () =>
      screen
        .getAllByRole("switch")
        .map((element) => (element.getAttribute("aria-label") ?? "").replace("Enable or disable ", ""));
    const headerState = (columnLabel: string) =>
      screen
        .getByRole("button", { name: `Sort by ${columnLabel}` })
        .closest("th")
        ?.getAttribute("aria-sort");

    // Backend order first: grouped by location.
    expect(switchNames()).toEqual(["OneDrive", "Updater", "notes.lnk"]);

    await user.click(screen.getByRole("button", { name: "Sort by Name and command" }));
    expect(switchNames()).toEqual(["notes.lnk", "OneDrive", "Updater"]);
    expect(headerState("Name and command")).toBe("ascending");
    await user.click(screen.getByRole("button", { name: "Sort by Name and command" }));
    expect(switchNames()).toEqual(["Updater", "OneDrive", "notes.lnk"]);
    expect(headerState("Name and command")).toBe("descending");

    await user.click(screen.getByRole("button", { name: "Sort by Location" }));
    expect(switchNames()).toEqual(["Updater", "OneDrive", "notes.lnk"]);
    expect(headerState("Location")).toBe("ascending");

    // State ascending puts enabled entries first.
    await user.click(screen.getByRole("button", { name: "Sort by State" }));
    expect(switchNames()).toEqual(["OneDrive", "Updater", "notes.lnk"]);
    expect(headerState("State")).toBe("ascending");
    await user.click(screen.getByRole("button", { name: "Sort by State" }));
    expect(switchNames()).toEqual(["notes.lnk", "Updater", "OneDrive"]);
    expect(headerState("State")).toBe("descending");
  });

  it("filters entries by name or command", async () => {
    const user = userEvent.setup();
    vi.mocked(listStartup).mockResolvedValue(entries);
    renderTab();
    await screen.findByText("OneDrive");

    await user.type(screen.getByPlaceholderText("Filter by name or command…"), "updater");
    expect(screen.getByText("Updater")).toBeInTheDocument();
    expect(screen.queryByText("OneDrive")).not.toBeInTheDocument();

    await user.clear(screen.getByPlaceholderText("Filter by name or command…"));
    await user.type(screen.getByPlaceholderText("Filter by name or command…"), "zzz");
    expect(screen.getByText("Nothing matches the filter")).toBeInTheDocument();
  });
});
