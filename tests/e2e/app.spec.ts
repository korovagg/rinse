import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

import { mockTauri, type MockTauriOptions } from "./mock";

function category(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    group: "user",
    requiresAdmin: false,
    defaultChecked: true,
    autoClean: true,
    bytes: 2048,
    files: 4,
    error: null,
    ...overrides,
  };
}

async function openApp(page: Page, options: MockTauriOptions = {}) {
  // Reduced motion disables entry animations (and makes accessibility colour checks stable).
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(mockTauri, options);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Rinse" })).toBeVisible();
  // Wait until the event listeners are registered before tests emit events.
  await expect
    .poll(async () =>
      (await backend(page)).calls.filter((call) => call.cmd === "plugin:event|listen").length,
    )
    .toBeGreaterThanOrEqual(6);
}

async function backend(page: Page) {
  return page.evaluate(
    () =>
      (window as unknown as { __mockTauri: { calls: Array<{ cmd: string; args: Record<string, unknown> }> } })
        .__mockTauri,
  );
}

async function calls(page: Page) {
  return (await backend(page)).calls;
}

async function emit(page: Page, event: string, payload: unknown) {
  await page.evaluate(
    ([name, data]) =>
      (
        window as unknown as {
          __mockTauri: { emit: (event: string, payload: unknown) => void };
        }
      ).__mockTauri.emit(name, data),
    [event, payload] as const,
  );
}

async function completeUserScan(page: Page, outcome: unknown) {
  await page.evaluate(
    (value) =>
      (
        window as unknown as {
          __mockTauri: { completeUserScan: (outcome: unknown) => void };
        }
      ).__mockTauri.completeUserScan(value),
    outcome,
  );
}

async function completeSystemScan(page: Page, outcome: unknown) {
  await page.evaluate(
    (value) =>
      (
        window as unknown as {
          __mockTauri: { completeSystemScan: (outcome: unknown) => void };
        }
      ).__mockTauri.completeSystemScan(value),
    outcome,
  );
}

async function completeClean(page: Page, summary: unknown) {
  await page.evaluate(
    (value) =>
      (
        window as unknown as {
          __mockTauri: { completeClean: (summary: unknown) => void };
        }
      ).__mockTauri.completeClean(value),
    summary,
  );
}

async function completeLargeScan(page: Page, result: unknown) {
  await page.evaluate(
    (value) =>
      (
        window as unknown as {
          __mockTauri: { completeLargeScan: (result: unknown) => void };
        }
      ).__mockTauri.completeLargeScan(value),
    result,
  );
}

async function failLargeScan(page: Page, error: unknown) {
  await page.evaluate(
    (value) =>
      (
        window as unknown as {
          __mockTauri: { failLargeScan: (error: unknown) => void };
        }
      ).__mockTauri.failLargeScan(value),
    error,
  );
}

test("scans and cleans with progress", async ({ page }) => {
  await openApp(page);
  await page.getByRole("button", { name: "Scan for junk" }).first().click();
  await expect
    .poll(async () => (await calls(page)).some((call) => call.cmd === "scan_user_junk"))
    .toBe(true);
  const scanCall = (await calls(page)).find((call) => call.cmd === "scan_user_junk");
  expect(scanCall?.args).toEqual({ exclusions: [] });

  await emit(page, "scan-progress", {
    category: "user_temp",
    state: "started",
    error: null,
  });
  await expect(page.getByText("Scanning: Temporary files")).toBeVisible();
  await emit(page, "scan-progress", {
    category: "user_temp",
    state: "finished",
    error: null,
  });
  await completeUserScan(page, {
    categories: [
      category("user_temp", { bytes: 2048, files: 4 }),
      category("browser_cache", { bytes: 1024, files: 2 }),
    ],
    cancelled: false,
  });

  await expect(page.getByText("Temporary files")).toBeVisible();
  await expect(page.getByText("2 KB")).toBeVisible();
  await expect(page.getByRole("button", { name: "Clean (2)" })).toBeVisible();
  await page.getByRole("button", { name: "Clean (2)" }).click();
  const dialog = page.getByRole("dialog", { name: "Clean selected categories?" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Clean (2)" }).click();

  await expect
    .poll(async () => (await calls(page)).some((call) => call.cmd === "clean_junk"))
    .toBe(true);
  const cleanCall = (await calls(page)).find((call) => call.cmd === "clean_junk");
  expect(cleanCall?.args).toEqual({
    userIds: ["user_temp", "browser_cache"],
    systemIds: [],
    exclusions: [],
    auto: false,
  });

  await expect(page.getByRole("button", { name: "Cancel cleaning" }).first()).toBeVisible();
  await emit(page, "clean-progress", {
    id: "user_temp",
    phase: "cleaning",
    freedBytes: null,
    deletedFiles: null,
    skippedFiles: null,
    error: null,
  });
  await expect(page.getByText("Cleaning…")).toBeVisible();
  await completeClean(page, {
    freedBytes: 3072,
    cancelled: false,
    results: [
      {
        id: "user_temp",
        status: "done",
        freedBytes: 2048,
        deletedFiles: 4,
        skippedFiles: 0,
        error: null,
      },
      {
        id: "browser_cache",
        status: "done",
        freedBytes: 1024,
        deletedFiles: 2,
        skippedFiles: 0,
        error: null,
      },
    ],
  });
  await expect(page.getByText("Freed 3 KB").first()).toBeVisible();
  await expect(page.getByText("Cleaned · 2 KB").first()).toBeVisible();
});

test("cancels user and system scans and shows partial results", async ({ page }) => {
  await openApp(page);
  await page.getByRole("button", { name: "Scan for junk" }).first().click();
  await emit(page, "scan-progress", {
    category: "user_temp",
    state: "started",
    error: null,
  });
  await page.getByRole("button", { name: "Cancel scan" }).first().click();
  await expect
    .poll(async () => (await calls(page)).some((call) => call.cmd === "cancel_scan"))
    .toBe(true);
  await completeUserScan(page, {
    categories: [category("user_temp", { bytes: 2048, files: 4 })],
    cancelled: true,
  });
  await expect(page.getByText("Scan cancelled — partial results shown.")).toBeVisible();
  await expect(page.getByText("Temporary files")).toBeVisible();

  await page.getByRole("button", { name: "Check system categories" }).click();
  await expect
    .poll(async () => (await calls(page)).some((call) => call.cmd === "scan_system_junk"))
    .toBe(true);
  await emit(page, "scan-progress", {
    category: "windows_temp",
    state: "started",
    error: null,
  });
  await page.getByRole("button", { name: "Cancel scan" }).first().click();
  await expect
    .poll(async () => (await calls(page)).filter((call) => call.cmd === "cancel_scan").length)
    .toBe(2);
  await completeSystemScan(page, {
    categories: [
      category("windows_temp", {
        group: "system",
        requiresAdmin: true,
        autoClean: false,
        bytes: 4096,
        files: 8,
      }),
    ],
    cancelled: true,
  });
  await expect(page.getByText("System temporary files")).toBeVisible();
  await expect(page.getByText("Scan cancelled — partial results shown.")).toBeVisible();
});

test("cancels cleaning and marks unfinished categories cancelled", async ({ page }) => {
  await openApp(page);
  await page.getByRole("button", { name: "Scan for junk" }).first().click();
  await completeUserScan(page, {
    categories: [
      category("user_temp", { bytes: 2048, files: 4 }),
      category("browser_cache", { bytes: 1024, files: 2 }),
    ],
    cancelled: false,
  });
  await page.getByRole("button", { name: "Clean (2)" }).click();
  await page
    .getByRole("dialog", { name: "Clean selected categories?" })
    .getByRole("button", { name: "Clean (2)" })
    .click();
  await expect
    .poll(async () => (await calls(page)).some((call) => call.cmd === "clean_junk"))
    .toBe(true);

  await page.getByRole("button", { name: "Cancel cleaning" }).first().click();
  await expect
    .poll(async () => (await calls(page)).some((call) => call.cmd === "cancel_clean"))
    .toBe(true);

  await completeClean(page, {
    freedBytes: 2048,
    cancelled: true,
    results: [
      {
        id: "user_temp",
        status: "done",
        freedBytes: 2048,
        deletedFiles: 4,
        skippedFiles: 0,
        error: null,
      },
      {
        id: "browser_cache",
        status: "cancelled",
        freedBytes: 0,
        deletedFiles: 0,
        skippedFiles: 0,
        error: null,
      },
    ],
  });
  await expect(
    page.getByText("Cleaning cancelled — partial results kept (2 KB freed)"),
  ).toBeVisible();
  await expect(page.getByText("Cancelled", { exact: true })).toBeVisible();
  await expect(page.getByText("Cleaned · 2 KB")).toBeVisible();
});

test("finds large files and cancels the search", async ({ page }) => {
  await openApp(page);
  await page.getByRole("tab", { name: "Largest files" }).click();
  await page.getByRole("button", { name: "Find large files" }).first().click();
  await expect
    .poll(async () => (await calls(page)).some((call) => call.cmd === "scan_large_files"))
    .toBe(true);
  const scanCall = (await calls(page)).find((call) => call.cmd === "scan_large_files");
  expect(scanCall?.args).toEqual({ minSizeMb: 100, exclusions: [] });

  await emit(page, "large-scan-progress", {
    scannedFiles: 42,
    found: 1,
    currentDir: "C:\\Users\\me",
  });
  await expect(page.getByText("Scanned files: 42 · found: 1")).toBeVisible();
  await page.getByRole("button", { name: "Cancel scan" }).last().click();
  await expect
    .poll(async () => (await calls(page)).some((call) => call.cmd === "cancel_large_scan"))
    .toBe(true);
  await failLargeScan(page, { code: "large_scan_cancelled" });
  await expect(page.getByText("Find large files", { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);

  await page.getByRole("button", { name: "Find large files" }).first().click();
  await completeLargeScan(page, {
    files: [
      {
        path: "C:\\Users\\me\\Videos\\movie.mkv",
        sizeBytes: 3 * 1024 * 1024 * 1024,
        modified: "2026-12-01T10:00:00Z",
      },
    ],
    totalFound: 1,
    totalBytes: 3 * 1024 * 1024 * 1024,
    scannedFiles: 100,
    truncated: false,
  });
  await expect(page.getByText("movie.mkv")).toBeVisible();
  await expect(page.getByText("3 GB").first()).toBeVisible();
});

test("settings dialog edits settings, hides the disabled toggle input, copies/imports JSON and traps focus", async ({
  page,
}) => {
  await openApp(page);
  const settingsButton = page.getByRole("button", { name: "Settings" });
  await settingsButton.click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await expect(dialog).toBeVisible();
  await expect(
    page.getByText(/Background checks run while Rinse is running in the notification area/),
  ).toBeVisible();

  // Regression: a disabled toggle must keep its native checkbox invisible (no naked checkbox on
  // top of the switch when autostart is off).
  const minimizedToggle = page.getByLabel("Start minimized to the tray");
  await expect(minimizedToggle).toBeDisabled();
  expect(await minimizedToggle.evaluate((element) => getComputedStyle(element).opacity)).toBe(
    "0",
  );

  await page.getByRole("switch", { name: "Check for junk in the background" }).click();
  await expect
    .poll(async () => {
      const list = await calls(page);
      const saved = list.filter((call) => call.cmd === "save_settings").at(-1);
      return (saved?.args.settings as { backgroundChecks?: boolean } | undefined)?.backgroundChecks;
    })
    .toBe(false);

  await page.getByRole("radio", { name: "Dark" }).click();
  await expect
    .poll(async () => page.evaluate(() => document.documentElement.dataset.theme))
    .toBe("dark");
  await expect
    .poll(async () => {
      const list = await calls(page);
      const saved = list.filter((call) => call.cmd === "save_settings").at(-1);
      return (saved?.args.settings as { theme?: string } | undefined)?.theme;
    })
    .toBe("dark");

  await page.getByRole("button", { name: "Copy settings" }).click();
  await expect
    .poll(async () => (await calls(page)).some((call) => call.cmd === "copy_to_clipboard"))
    .toBe(true);
  const copied = (await calls(page)).filter((call) => call.cmd === "copy_to_clipboard").at(-1);
  expect(String(copied?.args.text)).toContain('"theme": "dark"');
  await expect(page.getByText("Settings copied to clipboard.")).toBeVisible();

  await page.getByRole("button", { name: "Import settings" }).click();
  const textarea = page.getByLabel("Settings JSON");
  await textarea.fill("not json");
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page.getByRole("alert")).toHaveText("That is not valid Rinse settings JSON.");
  await textarea.fill('{"theme":"light","autoScan":true}');
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page.getByText("Settings imported.")).toBeVisible();
  await expect
    .poll(async () => {
      const list = await calls(page);
      const saved = list.filter((call) => call.cmd === "save_settings").at(-1);
      const value = saved?.args.settings as { theme?: string; autoScan?: boolean } | undefined;
      return [value?.theme, value?.autoScan].join(":");
    })
    .toBe("light:true");
  await expect
    .poll(async () => page.evaluate(() => document.documentElement.dataset.theme))
    .toBe("light");

  // Tab repeatedly: focus must stay inside the dialog.
  for (let index = 0; index < 25; index += 1) {
    await page.keyboard.press("Tab");
    const inside = await page.evaluate(() => {
      const active = document.activeElement;
      const dialogElement = document.querySelector('[role="dialog"]');
      return Boolean(active && dialogElement && dialogElement.contains(active));
    });
    expect(inside).toBe(true);
  }

  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(settingsButton).toBeFocused();
  expect((await calls(page)).some((call) => call.cmd === "sync_background_prefs")).toBe(false);
});

test("migrates legacy localStorage settings once into the Rust settings store", async ({
  page,
}) => {
  await openApp(page, {
    settings: { autoScan: true },
    legacyLocalStorage: {
      "rinse.theme": "dark",
      "rinse.lang": "pl",
      "rinse.autoScan": "off",
      "rinse.backgroundIntervalHours": "12",
      "rinse.largeFileThresholdMb": "500",
      "rinse.exclusions": JSON.stringify(["C:/Temp/Keep/"]),
    },
  });

  await expect
    .poll(async () => (await calls(page)).some((call) => call.cmd === "save_settings"))
    .toBe(true);
  const saved = (await calls(page)).find((call) => call.cmd === "save_settings")?.args
    .settings as Record<string, unknown>;
  expect(saved.theme).toBe("dark");
  expect(saved.language).toBe("pl");
  expect(saved.autoScan).toBe(false);
  expect(saved.backgroundIntervalHours).toBe(12);
  expect(saved.largeFileThresholdMb).toBe(500);
  expect(saved.exclusions).toEqual(["c:\\temp\\keep"]);

  await expect
    .poll(async () =>
      page.evaluate(() => ({
        theme: document.documentElement.dataset.theme,
        lang: document.documentElement.lang,
      })),
    )
    .toEqual({ theme: "dark", lang: "pl" });
  const storage = await page.evaluate(() => ({
    theme: localStorage.getItem("rinse.theme"),
    interval: localStorage.getItem("rinse.backgroundIntervalHours"),
    marker: localStorage.getItem("rinse.settingsMigrated"),
  }));
  expect(storage).toEqual({ theme: null, interval: null, marker: "1" });
  // autoScan was migrated to off, so no startup scan was triggered.
  expect((await calls(page)).some((call) => call.cmd === "scan_user_junk")).toBe(false);
});

test("consumes a pending notification click and opens What's new for an app update", async ({
  page,
}) => {
  await openApp(page, {
    settings: { autoScan: false, autoAppUpdates: false },
    pendingNotificationAction: "updater",
    updater: { version: "0.3.0", body: "- Cancelled operations leave partial results.\n" },
  });

  await expect
    .poll(async () =>
      (await calls(page)).some((call) => call.cmd === "take_pending_notification_action"),
    )
    .toBe(true);
  await expect
    .poll(async () => (await calls(page)).some((call) => call.cmd === "plugin:updater|check"))
    .toBe(true);
  await expect(page.getByRole("dialog", { name: "What's new in Rinse 0.3.0" })).toBeVisible();
  await expect(page.getByText("- Cancelled operations leave partial results.")).toBeVisible();
});

test("has no serious or critical accessibility violations on the main screen and settings", async ({
  page,
}) => {
  await openApp(page, { settings: { autoScan: true } });
  await expect
    .poll(async () => (await calls(page)).some((call) => call.cmd === "scan_user_junk"))
    .toBe(true);
  await completeUserScan(page, {
    categories: [
      category("user_temp", { bytes: 2048, files: 4 }),
      category("browser_cache", { bytes: 1024, files: 2 }),
      category("recycle_bin", { autoClean: false, bytes: 512, files: 1 }),
    ],
    cancelled: false,
  });
  await expect(page.getByText("Temporary files")).toBeVisible();
  await expect(page.getByRole("button", { name: "Clean (3)" })).toBeVisible();

  const mainResults = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  const seriousMain = mainResults.violations.filter(
    (violation) => violation.impact === "serious" || violation.impact === "critical",
  );
  expect(
    seriousMain.map((violation) => ({
      id: violation.id,
      nodes: violation.nodes.map(
        (node) => `${node.target.join(" ")}: ${node.failureSummary ?? ""}`,
      ),
    })),
  ).toEqual([]);

  await page.getByRole("button", { name: "Settings" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  const dialogResults = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  const seriousDialog = dialogResults.violations.filter(
    (violation) => violation.impact === "serious" || violation.impact === "critical",
  );
  expect(
    seriousDialog.map((violation) => ({
      id: violation.id,
      nodes: violation.nodes.map((node) => node.target.join(" ")),
    })),
  ).toEqual([]);
});
