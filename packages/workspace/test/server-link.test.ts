import { afterEach, beforeEach, expect, test, vi } from "vitest"
import * as Y from "yjs"

import {
  createLink,
  waitBefore,
  type Admission,
  type LinkOptions,
} from "../src/server/link.ts"

// The provider keeps the `Date.now` that is there when it is loaded, and would
// not notice the clock of these tests.
vi.hoisted(() => {
  const { Date: RealDate } = globalThis
  const now = RealDate.now.bind(RealDate)
  RealDate.now = () => (Date === RealDate ? now() : Date.now())
})

/** Opens at once and then says nothing. The test speaks for the server. */
class SilentSocket extends EventTarget {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static all: SilentSocket[] = []
  readyState = 0
  binaryType = ""
  onopen: ((event: Event) => void) | null = null
  constructor() {
    super()
    SilentSocket.all.push(this)
    queueMicrotask(() => {
      this.readyState = 1
      this.dispatchEvent(new Event("open"))
      this.onopen?.(new Event("open"))
    })
  }
  send() {}
  close() {
    this.readyState = 3
  }
  /** As the server ends it. */
  end(code: number) {
    this.readyState = 3
    this.dispatchEvent(new CloseEvent("close", { code }))
  }
}

/** That this person may edit, as `apps/server/src/sync/protocol.ts` has it. */
const roleMessage = new Uint8Array([
  ...[6, ...new TextEncoder().encode("source")],
  ...[2, 2],
  ...[10, ...new TextEncoder().encode("read-write")],
])

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal("WebSocket", SilentSocket)
  SilentSocket.all = []
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function start(answers: Partial<LinkOptions> = {}) {
  const options = {
    url: "ws://unitex.example/",
    doc: new Y.Doc(),
    admit: vi.fn(async (): Promise<Admission> => "ok"),
    onScope: vi.fn(),
    onSynced: vi.fn(),
    onAllStored: vi.fn(),
    onStatus: vi.fn(),
    onFailed: vi.fn(),
    onEnd: vi.fn(),
    ...answers,
  }
  const link = createLink(options)
  link.start()
  return { link, ...options }
}

test("gives up a connection that opens and never says anything", async () => {
  const { link, onFailed } = start()
  await vi.advanceTimersByTimeAsync(20_000)
  expect(SilentSocket.all).toHaveLength(1)
  expect(onFailed).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(20_000)
  expect(onFailed).toHaveBeenCalled()
  expect(SilentSocket.all.length).toBeGreaterThan(1)
  link.stop()
})

test("asks who is signed in before each connection", async () => {
  const answers: Admission[] = ["unreachable", "ok", "ok", "signed-out"]
  const { link, onEnd } = start({ admit: async () => answers.shift()! })
  await vi.advanceTimersByTimeAsync(6000)
  expect(SilentSocket.all).toHaveLength(1)
  // The session ended, and the browser has a new one: once more, at once.
  SilentSocket.all[0]!.end(4401)
  await vi.advanceTimersByTimeAsync(100)
  expect(SilentSocket.all).toHaveLength(2)
  SilentSocket.all[1]!.end(1006)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(onEnd).toHaveBeenCalledExactlyOnceWith("signed-out")
  expect(SilentSocket.all).toHaveLength(2)
  link.stop()
})

test.each([
  [4403, "no-access"],
  [4410, "project-deleted"],
  [1009, "too-large"],
])("does not come back after %i, until someone asks", async (code, end) => {
  const { link, onEnd } = start()
  await vi.advanceTimersByTimeAsync(100)
  SilentSocket.all[0]!.end(code)
  await vi.advanceTimersByTimeAsync(300_000)
  expect(onEnd).toHaveBeenCalledExactlyOnceWith(end)
  expect(SilentSocket.all).toHaveLength(1)
  link.retry()
  await vi.advanceTimersByTimeAsync(100)
  expect(SilentSocket.all).toHaveLength(2)
  link.stop()
})

test("comes back later when there are too many connections", async () => {
  const { link, onEnd, onFailed } = start()
  await vi.advanceTimersByTimeAsync(100)
  SilentSocket.all[0]!.end(4429)
  await vi.advanceTimersByTimeAsync(25_000)
  expect(SilentSocket.all).toHaveLength(1)
  expect(onFailed).toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(40_000)
  expect(SilentSocket.all.length).toBeGreaterThan(1)
  expect(onEnd).not.toHaveBeenCalled()
  link.stop()
})

test("waits longer for the first content of a large project", async () => {
  const { link } = start()
  const says = (data: Uint8Array) =>
    SilentSocket.all
      .at(-1)!
      .dispatchEvent(new MessageEvent("message", { data }))
  await vi.advanceTimersByTimeAsync(100)
  says(roleMessage)
  // After these, the text is on its way, and nothing else fits on the line.
  await vi.advanceTimersByTimeAsync(40_000)
  expect(SilentSocket.all).toHaveLength(2)
  says(roleMessage)
  await vi.advanceTimersByTimeAsync(45_000)
  expect(SilentSocket.all).toHaveLength(2)
  expect(SilentSocket.all[1]!.readyState).toBe(SilentSocket.OPEN)
  link.stop()
})

test("coming back to the tab does not end a slow first download", async () => {
  const { link } = start()
  await vi.advanceTimersByTimeAsync(100)
  SilentSocket.all[0]!.dispatchEvent(
    new MessageEvent("message", { data: roleMessage })
  )
  await vi.advanceTimersByTimeAsync(18_000)
  dispatchEvent(new Event("online"))
  await vi.advanceTimersByTimeAsync(1000)
  expect(SilentSocket.all).toHaveLength(1)
  expect(SilentSocket.all[0]!.readyState).toBe(SilentSocket.OPEN)
  link.stop()
})

test("notices at once when the browser goes offline", async () => {
  const answers: Admission[] = ["ok", "ok", "unreachable"]
  const { link, onStatus } = start({
    admit: async () => answers.shift() ?? "unreachable",
  })
  await vi.advanceTimersByTimeAsync(100)
  SilentSocket.all[0]!.dispatchEvent(
    new MessageEvent("message", { data: roleMessage })
  )
  expect(onStatus).toHaveBeenLastCalledWith(true)
  const isOnline = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false)
  // A server on this computer still answers.
  dispatchEvent(new Event("offline"))
  await vi.advanceTimersByTimeAsync(100)
  expect(onStatus).toHaveBeenLastCalledWith(true)
  dispatchEvent(new Event("offline"))
  await vi.advanceTimersByTimeAsync(100)
  expect(onStatus).toHaveBeenLastCalledWith(false)
  isOnline.mockRestore()
  link.stop()
})

test("clients that lose the server together come back apart", () => {
  const waits = Array.from({ length: 11 }, (_, i) => waitBefore(1, i / 10))
  expect(Math.max(...waits) - Math.min(...waits)).toBeGreaterThan(4000)
  expect(waitBefore(1, 1)).toBeLessThanOrEqual(5000)
  expect(waitBefore(50, 1)).toBeLessThanOrEqual(30_000)
})
