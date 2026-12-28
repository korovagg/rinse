/** Keyboard shortcut helpers. */

type ShortcutEvent = Pick<
  KeyboardEvent,
  "key" | "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey"
>;

/**
 * True for Ctrl+F / Cmd+F. Matches the physical `KeyF` code so the shortcut works in non-Latin
 * keyboard layouts (for example Russian, where F produces `key: "а"`), with a `key` fallback for
 * synthetic events that do not carry a code.
 */
export function isFindShortcut(event: ShortcutEvent): boolean {
  if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) {
    return false;
  }
  return event.code === "KeyF" || event.key.toLowerCase() === "f";
}
