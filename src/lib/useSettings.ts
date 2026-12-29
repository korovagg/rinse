// Settings state backed by the Rust-owned settings store. Every change is applied optimistically
// and persisted via `save_settings`; out-of-order responses are ignored using a ticket counter.

import { useCallback, useRef, useState } from "react";

import { normalizeSettings, saveSettings, type Settings } from "./settings";

export interface SettingsController {
  settings: Settings;
  updateSettings: (
    patch: Partial<Settings> | ((current: Settings) => Partial<Settings>),
  ) => void;
  replaceSettings: (value: unknown) => void;
}

export function useSettings(
  initial: Settings,
  onError?: (error: unknown) => void,
): SettingsController {
  const [settings, setSettings] = useState<Settings>(initial);
  const currentRef = useRef<Settings>(initial);
  const ticketRef = useRef(0);
  const errorRef = useRef(onError);
  errorRef.current = onError;

  const persist = useCallback((next: Settings) => {
    const ticket = ++ticketRef.current;
    void saveSettings(next)
      .then((saved) => {
        if (ticket === ticketRef.current) {
          currentRef.current = saved;
          setSettings(saved);
        }
      })
      .catch((error) => {
        if (ticket === ticketRef.current) {
          errorRef.current?.(error);
        }
      });
  }, []);

  const apply = useCallback(
    (next: Settings) => {
      currentRef.current = next;
      setSettings(next);
      persist(next);
    },
    [persist],
  );

  const updateSettings = useCallback(
    (patch: Partial<Settings> | ((current: Settings) => Partial<Settings>)) => {
      const current = currentRef.current;
      const delta = typeof patch === "function" ? patch(current) : patch;
      const merged = normalizeSettings({
        ...current,
        ...delta,
      });
      apply(merged);
    },
    [apply],
  );

  const replaceSettings = useCallback(
    (value: unknown) => {
      apply(normalizeSettings(value));
    },
    [apply],
  );

  return { settings, updateSettings, replaceSettings };
}
