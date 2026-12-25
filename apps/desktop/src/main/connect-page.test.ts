import { EventEmitter } from "node:events"

import type { WebContents } from "electron"
import { expect, test, vi } from "vitest"

import { connectChoices } from "./connect-page.ts"

vi.mock("electron", () => ({ ipcMain: {} }))

test.each(["did-navigate", "render-process-gone", "destroyed"])(
  "folders close with the page, after %s",
  (end) => {
    const close = vi.fn(() => Promise.resolve())
    const choices = { ask: vi.fn(), folder: vi.fn(), close }
    const page = new EventEmitter() as unknown as WebContents
    const chosen = connectChoices(choices)
    // Asking for a folder opens one too.
    expect(chosen.of(page)).toBe(choices)
    expect(chosen.of(page)).toBe(choices)
    const say = (page as unknown as EventEmitter).emit.bind(page)
    say("did-navigate-in-page")
    expect(close).not.toHaveBeenCalled()
    say(end)
    expect(close.mock.calls).toEqual([[]])
    // The page that comes next has its own end.
    chosen.of(page)
    say(end)
    expect(close).toHaveBeenCalledTimes(2)
  }
)
