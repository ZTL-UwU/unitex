import type { Connection } from "@unitex/app-ui"
import { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { useSettled } from "../src/window/settled.ts"

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

test("a lost connection shows after a while, also if it comes and goes", () => {
  const Shown = ({ now }: { now: Connection }) => useSettled(now)
  const place = document.createElement("div")
  const root = createRoot(place)
  const during = (now: Connection, ms: number) => {
    act(() => root.render(createElement(Shown, { now })))
    act(() => void vi.advanceTimersByTime(ms))
    return place.textContent
  }
  expect(during("reconnecting", 5900)).toBe("online")
  expect(during("online", 100)).toBe("online")
  expect(during("offline", 1900)).toBe("online")
  expect(during("offline", 200)).toBe("offline")
  expect(during("reconnecting", 900)).toBe("offline")
  expect(during("reconnecting", 200)).toBe("reconnecting")
  expect(during("online", 10)).toBe("online")

  // Never the same for 6 seconds, and never online.
  expect(during("reconnecting", 2500)).toBe("online")
  expect(during("sending", 2500)).toBe("online")
  expect(during("reconnecting", 900)).toBe("online")
  expect(during("reconnecting", 200)).toBe("reconnecting")
  act(() => root.unmount())
})
