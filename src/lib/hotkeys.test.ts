import { describe, expect, it } from "vitest";

import { isFindShortcut } from "./hotkeys";

type ShortcutEvent = Parameters<typeof isFindShortcut>[0];

function event(overrides: Partial<ShortcutEvent> = {}): ShortcutEvent {
  return {
    key: "f",
    code: "KeyF",
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    ...overrides,
  };
}

describe("isFindShortcut", () => {
  it("matches Ctrl+F in a Latin layout", () => {
    expect(isFindShortcut(event({ ctrlKey: true }))).toBe(true);
    expect(isFindShortcut(event({ ctrlKey: true, code: "KeyF", key: "F" }))).toBe(true);
  });

  it("matches Ctrl+F in a non-Latin layout such as Russian", () => {
    // Russian layout: physical F key produces the Cyrillic "а".
    expect(isFindShortcut(event({ ctrlKey: true, code: "KeyF", key: "а" }))).toBe(true);
    expect(isFindShortcut(event({ ctrlKey: true, code: "KeyF", key: "А" }))).toBe(true);
  });

  it("matches Cmd+F and falls back to the key when code is missing", () => {
    expect(isFindShortcut(event({ metaKey: true, code: "KeyF", key: "а" }))).toBe(true);
    expect(isFindShortcut(event({ metaKey: true, code: "", key: "f" }))).toBe(true);
    expect(isFindShortcut(event({ ctrlKey: true, code: "", key: "F" }))).toBe(true);
  });

  it("ignores other keys and modifier combinations", () => {
    expect(isFindShortcut(event())).toBe(false);
    expect(isFindShortcut(event({ ctrlKey: true, code: "KeyG", key: "g" }))).toBe(false);
    expect(isFindShortcut(event({ ctrlKey: true, code: "KeyG", key: "а" }))).toBe(false);
    expect(isFindShortcut(event({ ctrlKey: true, altKey: true }))).toBe(false);
    expect(isFindShortcut(event({ ctrlKey: true, shiftKey: true }))).toBe(false);
  });
});
