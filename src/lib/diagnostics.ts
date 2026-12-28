// Builds the text copied by "Copy diagnostics" for bug reports (no network, no telemetry).

export const DIAGNOSTICS_LOG_LINES = 150;

export interface DiagnosticsInfo {
  appVersion: string;
  language: string;
  platform: string;
  logs: string[];
}

export function buildDiagnostics(info: DiagnosticsInfo): string {
  const lines = info.logs.slice(-DIAGNOSTICS_LOG_LINES);
  return [
    `Rinse ${info.appVersion || "unknown"}`,
    `Language: ${info.language}`,
    `Platform: ${info.platform}`,
    "",
    `--- Last ${lines.length} log line(s) ---`,
    ...lines,
  ].join("\n");
}
