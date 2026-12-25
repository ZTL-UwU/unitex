import type { ServerDocument } from "@unitex/workspace/server"
import { expect, test, vi } from "vitest"

import { folderDocument } from "../src/page/folder-document.ts"

/** A project of a server, as this device and the server have it. */
function open() {
  const now = {
    problem: null as "full" | null,
    hasUnsent: false,
    isDeleted: false,
    isReadOnly: false,
  }
  const listeners = {
    session: new Set<() => void>(),
    sync: new Set<() => void>(),
  }
  const listen = (to: Set<() => void>) => (listener: () => void) => {
    to.add(listener)
    return () => void to.delete(listener)
  }
  const document = folderDocument({
    getSaveProblem: () => now.problem,
    save: async () => now.problem === null,
    subscribe: listen(listeners.session),
    sync: {
      getState: () => now,
      checkUnsent: async () => now.hasUnsent,
      subscribe: listen(listeners.sync),
    },
  } as unknown as ServerDocument)
  const look = async () => [document.getSaveProblem(), await document.save()]
  return { now, listeners, document, look }
}

test("the folder gets what this device or the server has, and nothing else", async () => {
  const { now, look } = open()
  // In both, then only here, then only on the server, then in neither.
  expect(await look()).toEqual([null, true])
  now.hasUnsent = true
  expect(await look()).toEqual([null, true])
  Object.assign(now, { problem: "full", hasUnsent: false })
  expect(await look()).toEqual([null, true])
  now.hasUnsent = true
  expect(await look()).toEqual(["full", false])
})

test("the folder gets nothing more once the copy was deleted", async () => {
  const { now, look } = open()
  now.isDeleted = true
  expect(await look()).toEqual(["failed", false])
  now.hasUnsent = true
  expect(await look()).toEqual(["failed", false])
})

test("knows whether the person may change it", () => {
  const { now, document } = open()
  expect(document.isReadOnly!()).toBe(false)
  now.isReadOnly = true
  expect(document.isReadOnly!()).toBe(true)
})

test("hears of both, and stops", () => {
  const { listeners, document } = open()
  const listener = vi.fn()
  const stop = document.subscribe(listener)
  for (const all of Object.values(listeners)) all.forEach((tell) => tell())
  expect(listener).toHaveBeenCalledTimes(2)
  stop()
  expect(Object.values(listeners).map(({ size }) => size)).toEqual([0, 0])
})
