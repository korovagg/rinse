import { describe, expect, it } from "vitest";

import { DIAGNOSTICS_LOG_LINES, buildDiagnostics } from "./diagnostics";

describe("buildDiagnostics", () => {
  it("includes the app name, language, platform and the last log lines", () => {
    const logs = Array.from({ length: DIAGNOSTICS_LOG_LINES + 10 }, (_, index) => `line ${index}`);
    const text = buildDiagnostics({
      appVersion: "0.1.0",
      language: "auto",
      platform: "Windows",
      logs,
    });
    expect(text).toContain("Rinse 0.1.0");
    expect(text).toContain("Language: auto");
    expect(text).toContain("Platform: Windows");
    expect(text).toContain(`Last ${DIAGNOSTICS_LOG_LINES} log line(s)`);
    expect(text).not.toContain("line 0\n");
    expect(text).toContain(`line ${DIAGNOSTICS_LOG_LINES + 9}`);
  });

  it("falls back to unknown when the version is empty", () => {
    const text = buildDiagnostics({ appVersion: "", language: "en", platform: "", logs: [] });
    expect(text).toContain("Rinse unknown");
    expect(text).toContain("Last 0 log line(s)");
  });
});
