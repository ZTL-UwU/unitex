import type { Text } from "./text.ts"

/** Why the browser did not store something, from the error it gave. */
export const whyNotStored = (error: unknown, text: Text): string =>
  error instanceof DOMException && error.name === "QuotaExceededError"
    ? text.notStoredFull
    : text.notStored
