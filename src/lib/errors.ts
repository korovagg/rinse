import type { AppError } from "./ipc";

/** Normalizes an unknown thrown value (IPC rejection, Error, string) into the structured error shape. */
export function asAppError(error: unknown): AppError {
  if (error && typeof error === "object" && "code" in error) {
    return error as AppError;
  }
  return { code: "internal", detail: typeof error === "string" ? error : undefined };
}
