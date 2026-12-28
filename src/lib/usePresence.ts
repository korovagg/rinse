import { useEffect, useState } from "react";

/** Duration of the modal exit animation; keep in sync with `modal-out` in styles.css. */
export const MODAL_EXIT_MS = 150;

export interface PresenceState {
  /** Whether the element should still be rendered (including while it animates out). */
  mounted: boolean;
  /** True while the element is playing its exit animation. */
  closing: boolean;
}

/**
 * Keeps conditionally rendered dialogs mounted long enough to play their exit animation
 * before they are removed from the DOM.
 */
export function usePresence(open: boolean, exitMs = MODAL_EXIT_MS): PresenceState {
  const [mounted, setMounted] = useState(open);
  const [closing, setClosing] = useState(false);

  useEffect(() => {
    if (open) {
      setMounted(true);
      setClosing(false);
      return;
    }
    if (!mounted) {
      return;
    }
    setClosing(true);
    const timer = window.setTimeout(() => {
      setMounted(false);
      setClosing(false);
    }, exitMs);
    return () => window.clearTimeout(timer);
  }, [open, mounted, exitMs]);

  return { mounted, closing };
}
