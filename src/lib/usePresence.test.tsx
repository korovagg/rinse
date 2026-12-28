import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MODAL_EXIT_MS, usePresence } from "./usePresence";

describe("usePresence", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("stays mounted while closing and unmounts after the exit delay", () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(({ open }) => usePresence(open), {
      initialProps: { open: false },
    });
    expect(result.current).toEqual({ mounted: false, closing: false });

    rerender({ open: true });
    expect(result.current).toEqual({ mounted: true, closing: false });

    rerender({ open: false });
    expect(result.current).toEqual({ mounted: true, closing: true });

    act(() => {
      vi.advanceTimersByTime(MODAL_EXIT_MS - 1);
    });
    expect(result.current).toEqual({ mounted: true, closing: true });

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current).toEqual({ mounted: false, closing: false });
  });

  it("cancels a pending exit when reopened", () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(({ open }) => usePresence(open), {
      initialProps: { open: true },
    });

    rerender({ open: false });
    expect(result.current).toEqual({ mounted: true, closing: true });

    rerender({ open: true });
    expect(result.current).toEqual({ mounted: true, closing: false });

    act(() => {
      vi.advanceTimersByTime(MODAL_EXIT_MS * 2);
    });
    expect(result.current).toEqual({ mounted: true, closing: false });
  });

  it("supports a custom exit duration", () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(({ open }) => usePresence(open, 40), {
      initialProps: { open: true },
    });
    rerender({ open: false });
    act(() => {
      vi.advanceTimersByTime(40);
    });
    expect(result.current).toEqual({ mounted: false, closing: false });
  });
});
