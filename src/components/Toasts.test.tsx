import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import i18n from "../i18n";
import {
  TOAST_EXIT_MS,
  TOAST_TTL_MS,
  Toasts,
  type ToastMessage,
} from "./Toasts";

function toast(overrides: Partial<ToastMessage> = {}): ToastMessage {
  return {
    id: 1,
    tone: "ok",
    lines: ["Freed 1 GB", "All done"],
    ...overrides,
  };
}

describe("Toasts", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("renders lines, tone classes, roles and a timed progress bar", () => {
    const { container } = render(
      <Toasts
        toasts={[
          toast(),
          toast({ id: 2, tone: "bad", lines: ["Something failed"] }),
          toast({ id: 3, tone: "warn", lines: ["Careful"] }),
        ]}
        onDismiss={vi.fn()}
      />,
    );

    expect(screen.getByText("Freed 1 GB")).toBeInTheDocument();
    expect(screen.getByText("All done")).toBeInTheDocument();
    expect(screen.getByText("Something failed")).toBeInTheDocument();
    expect(screen.getByText("Careful")).toBeInTheDocument();

    const toasts = container.querySelectorAll(".toast");
    expect(toasts).toHaveLength(3);
    expect(toasts[0]).toHaveClass("toast", "toast-ok");
    expect(toasts[1]).toHaveClass("toast", "toast-bad");
    expect(toasts[2]).toHaveClass("toast", "toast-warn");
    expect(toasts[0]).toHaveAttribute("role", "status");
    expect(toasts[1]).toHaveAttribute("role", "alert");

    const progress = container.querySelector(".toast-progress") as HTMLElement;
    expect(progress).not.toBeNull();
    expect(progress.style.animationDuration).toBe(`${TOAST_TTL_MS}ms`);
    expect(container.querySelector(".toasts")).toHaveAttribute("aria-live", "polite");
  });

  it("auto-hides after the TTL and exit animation", () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    render(<Toasts toasts={[toast()]} onDismiss={onDismiss} />);

    act(() => {
      vi.advanceTimersByTime(TOAST_TTL_MS - 1);
    });
    expect(document.querySelector(".toast-leaving")).toBeNull();
    expect(onDismiss).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(document.querySelector(".toast-leaving")).not.toBeNull();
    expect(onDismiss).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(TOAST_EXIT_MS);
    });
    expect(onDismiss).toHaveBeenCalledWith(1);
  });

  it("closes via the close button with the exit animation", () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    render(<Toasts toasts={[toast()]} onDismiss={onDismiss} />);

    const close = screen.getByRole("button", { name: "Dismiss" });
    act(() => {
      fireEvent.click(close);
    });
    expect(document.querySelector(".toast-leaving")).not.toBeNull();
    expect(onDismiss).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(TOAST_EXIT_MS);
    });
    expect(onDismiss).toHaveBeenCalledWith(1);
  });
});
