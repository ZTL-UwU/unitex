import { expect, vi } from "vitest"
import * as Y from "yjs"

import type { ContentHash } from "./bytes.ts"
import { hashContent } from "./bytes.ts"
import { MAX_NAMED_VERSIONS, WINDOW_MS, type HistoryPart } from "./history.ts"
import type { ProjectId, VersionId } from "./ids.ts"
import {
  TooManyVersionsError,
  type BlobStore,
  type DocumentStore,
  type ProjectList,
  type ProjectRecord,
  type StoredBlob,
} from "./storage.ts"

/**
 * One behaviour that every implementation of an interface has. A contract is a
 * plain list, so that a test can also run it against a broken implementation
 * and see which cases fail. In a `*.test.ts` file:
 *
 * ```ts
 * describe("SQLite documents", () => {
 *   for (const { name, run } of documentStoreContract(harness)) test(name, run)
 * })
 * ```
 */
export interface ContractCase {
  name: string
  /** Rejects if the implementation breaks the contract. */
  run(): Promise<void>
}

/** How a contract gets at an adapter. Each case opens its own store. */
export interface StoreHarness<Store> {
  /** A new, empty store that shares nothing with earlier ones. */
  open(): Promise<Store>
  /**
   * Opens the same data again, as after a restart. Do not shut the first store
   * down cleanly if a crash would not. In-memory adapters return the same store.
   */
  reopen(store: Store): Promise<Store>
  /** Cleans up after a case, whether or not it passed. */
  dispose?(store: Store): Promise<void>
}

export interface BlobStoreHarness extends StoreHarness<BlobStore> {
  /** Changes a stored file behind the store's back. */
  damage(store: BlobStore, hash: ContentHash): Promise<void>
  /** The smallest difference `storedAt` shows. S3 counts whole seconds. */
  clockStepMs?: number
}

/**
 * The stores of `documentStoreContract` fold a history that is larger, in place
 * of `MAX_HISTORY_BYTES`.
 */
export const TEST_HISTORY_BYTES = 20_000

const projectA = "00000000-0000-4000-8000-00000000000a" as ProjectId
const projectB = "00000000-0000-4000-8000-00000000000b" as ProjectId

const bytes = (...values: number[]) => new Uint8Array(values)
const versionId = (number: number) =>
  `00000000-0000-4000-9000-${String(number).padStart(12, "0")}` as VersionId

/** Compares content only: adapters may return a Node `Buffer`. */
const plain = (value: Uint8Array | null) => value && Array.from(value)

function casesFor<Store>(
  harness: StoreHarness<Store>,
  cases: Record<string, (store: Store) => Promise<void>>
): ContractCase[] {
  return Object.entries(cases).map(([name, check]) => ({
    name,
    async run() {
      const store = await harness.open()
      try {
        await check(store)
      } finally {
        await harness.dispose?.(store)
      }
    },
  }))
}

export function projectListContract(
  harness: StoreHarness<ProjectList>
): ContractCase[] {
  const record = (id: ProjectId, name: string): ProjectRecord => ({
    id,
    name,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_001,
  })

  return casesFor(harness, {
    "reads as empty at first": async (store) => {
      expect(await store.list()).toEqual([])
      expect(await store.get(projectA)).toBeNull()
      await store.delete(projectA)
    },

    "keeps every field, also after a restart": async (store) => {
      const a = record(projectA, "Thèse 论文 'quoted' 🙂")
      const b = record(projectB, "b")
      await store.put(a)
      await store.put(b)
      for (const list of [store, await harness.reopen(store)]) {
        expect(await list.get(projectA)).toEqual(a)
        const all = await list.list()
        expect(all.sort((x, y) => (x.id < y.id ? -1 : 1))).toEqual([a, b])
      }
    },

    "replaces a record with the same ID": async (store) => {
      await store.put(record(projectA, "old"))
      const renamed = {
        ...record(projectA, "new"),
        updatedAt: 1_800_000_000_000,
      }
      await store.put(renamed)
      expect(await store.list()).toEqual([renamed])
    },

    "deletes only the named project": async (store) => {
      await store.put(record(projectA, "a"))
      await store.put(record(projectB, "b"))
      await store.delete(projectA)
      expect(await store.get(projectA)).toBeNull()
      expect(await store.list()).toEqual([record(projectB, "b")])
    },

    "keeps its own copy of a record": async (store) => {
      const mine = record(projectA, "original")
      await store.put(mine)
      mine.name = "changed after put"
      const read = (await store.get(projectA))!
      expect(read.name).toBe("original")
      read.name = "changed after get"
      expect((await store.get(projectA))!.name).toBe("original")
    },
  })
}

/** Someone who types into a stored document. */
function writer(store: DocumentStore, project = projectA) {
  const doc = new Y.Doc()
  const text = doc.getText()
  let updates: Uint8Array[] = []
  doc.on("update", (update: Uint8Array) => updates.push(update))
  return {
    text: () => text.toString(),
    /** Stores one update. */
    async write(change: (text: Y.Text) => void) {
      updates = []
      doc.transact(() => change(text))
      await store.append(project, updates[0]!)
      return (await store.load(project)).cursor
    },
    /** What an app does from time to time. */
    async compact(keep: "history" | "nothing" = "history") {
      const { updates, cursor } = await store.load(project)
      await store.compact(project, cursor, merged(updates), keep)
    },
  }
}

function merged(updates: readonly Uint8Array[]): Uint8Array {
  const doc = new Y.Doc()
  for (const update of updates) Y.applyUpdate(doc, update)
  return Y.encodeStateAsUpdate(doc)
}

const textOf = (updates: readonly Uint8Array[]) => {
  const doc = new Y.Doc()
  for (const update of updates) Y.applyUpdate(doc, update)
  return doc.getText().toString()
}

/** With `gc: false`, a document has its deleted text, too. */
export function textWithDeleted(doc: Y.Doc): string {
  let text = ""
  for (let item = doc.getText()._start; item; item = item.right) {
    if (item.content instanceof Y.ContentString) text += item.content.str
  }
  return text
}

/** The text at the end of each window, from the parts alone. */
export function textsOf(parts: readonly HistoryPart[]): Record<number, string> {
  const doc = new Y.Doc()
  const texts: Record<number, string> = {}
  for (const { seq, update } of parts) {
    Y.applyUpdate(doc, update)
    texts[seq] = doc.getText().toString()
  }
  expect(doc.store.pendingStructs).toBeNull()
  expect(doc.store.pendingDs).toBeNull()
  return texts
}

/** Lets a case decide what time it is. Only `Date` is replaced. */
async function atTimes(
  check: (setTime: (at: number) => void) => Promise<void>
) {
  try {
    await check((at) => void vi.setSystemTime(at))
  } finally {
    vi.useRealTimers()
  }
}
const noon = Date.UTC(2026, 0, 2, 12)
const minute = 60_000

/** Makes a history that is larger than the stores of the tests allow. */
function largeHistory(store: DocumentStore, setTime: (at: number) => void) {
  const ana = writer(store)
  let steps = 0
  return {
    /** Starts a new history, with hardly any text. */
    async startAnew() {
      await ana.write((text) => text.delete(0, text.length - 1))
      await ana.compact("nothing")
    },
    isFolded: async () => (await store.loadHistory(projectA)).completeSince,
    /** By so many times the limit. Only passages get smaller by folding. */
    async grow(
      what: "typing" | "passages",
      times: number,
      windows = Math.ceil(times * 10)
    ) {
      const size = (times * TEST_HISTORY_BYTES) / windows
      for (let i = 0; i < windows; i++) {
        setTime(noon + steps++ * 2 * WINDOW_MS)
        await ana.write((text) => text.insert(0, "x".repeat(size)))
        if (what === "passages") await ana.write((text) => text.delete(0, size))
        await ana.compact()
      }
    },
  }
}

/** For what a store does later. */
const settled = (ms = 100) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms))

export function documentStoreContract(
  harness: StoreHarness<DocumentStore>
): ContractCase[] {
  const updates = async (store: DocumentStore, project = projectA) =>
    (await store.load(project)).updates.map(plain)

  return casesFor(harness, {
    "reads as empty at first": async (store) => {
      expect(await store.load(projectA)).toEqual({ updates: [], cursor: 0 })
      await store.delete(projectA)
    },

    "returns updates in order, also after a restart": async (store) => {
      // More than ten, so that numbers sorted as text would show.
      const all = Array.from({ length: 12 }, (_, i) => [i, 0, 255])
      for (const update of all) await store.append(projectA, bytes(...update))
      expect(await updates(store)).toEqual(all)
      expect(await updates(await harness.reopen(store))).toEqual(all)
    },

    "keeps updates that arrive together": async (store) => {
      const values = Array.from({ length: 20 }, (_, i) => i)
      await Promise.all(values.map((i) => store.append(projectA, bytes(i))))
      const stored = (await updates(store)).map((update) => update![0]!)
      expect(stored.sort((a, b) => a - b)).toEqual(values)
    },

    "keeps projects apart": async (store) => {
      await store.append(projectA, bytes(1))
      await store.append(projectB, bytes(2))
      expect(await updates(store, projectB)).toEqual([[2]])

      const { cursor } = await store.load(projectA)
      await store.compact(projectB, cursor, bytes(9), "nothing")
      expect(await updates(store, projectB)).toEqual([[2]])

      await store.delete(projectA)
      expect(await updates(store, projectB)).toEqual([[2]])
    },

    "raises the cursor with every update": async (store) => {
      await store.append(projectA, bytes(1))
      const first = (await store.load(projectA)).cursor
      await store.append(projectA, bytes(2))
      const second = (await store.load(projectA)).cursor
      expect(first).toBeGreaterThan(0)
      expect(second).toBeGreaterThan(first)
    },

    "compacts what was loaded and keeps later updates": async (store) => {
      await store.append(projectA, bytes(1))
      await store.append(projectA, bytes(2))
      const { cursor } = await store.load(projectA)
      await store.append(projectA, bytes(3))
      await store.compact(projectA, cursor, bytes(1, 2), "nothing")
      expect(await updates(store)).toEqual([[1, 2], [3]])
      expect(await updates(await harness.reopen(store))).toEqual([[1, 2], [3]])
    },

    "ignores a compaction that lost a race": async (store) => {
      await store.append(projectA, bytes(1))
      const early = (await store.load(projectA)).cursor
      await store.append(projectA, bytes(2))
      const late = (await store.load(projectA)).cursor
      await store.compact(projectA, late, bytes(1, 2), "nothing")
      await store.compact(projectA, early, bytes(1), "nothing")
      expect(await updates(store)).toEqual([[1, 2]])
      expect((await store.load(projectA)).cursor).toBe(late)
    },

    "does not bring a deleted document back": async (store) => {
      await store.append(projectA, bytes(1))
      const { cursor } = await store.load(projectA)
      await store.delete(projectA)
      await store.compact(projectA, cursor, bytes(1), "nothing")
      for (const opened of [store, await harness.reopen(store)]) {
        expect(await updates(opened)).toEqual([])
      }
    },

    "never uses a number twice": async (store) => {
      await store.append(projectA, bytes(1))
      const { cursor } = await store.load(projectA)
      await store.delete(projectA)
      const opened = await harness.reopen(store)
      await opened.append(projectA, bytes(2))
      expect((await opened.load(projectA)).cursor).toBeGreaterThan(cursor)
    },

    "keeps its own copy of bytes": async (store) => {
      const mine = bytes(1, 2)
      await store.append(projectA, mine)
      mine.fill(9)
      expect(await updates(store)).toEqual([[1, 2]])
      ;(await store.load(projectA)).updates[0]!.fill(9)
      expect(await updates(store)).toEqual([[1, 2]])
    },

    "has no history at first": async (store) => {
      const nothing = { parts: [], versions: [], completeSince: 0 }
      expect(await store.loadHistory(projectA)).toEqual(nothing)
      const name = { id: versionId(1), name: "x", seq: null }
      await expect(store.nameVersion(projectA, name)).rejects.toThrow()
      await store.renameVersion(projectA, versionId(1), "y")
      await store.deleteVersion(projectA, versionId(1))
      expect(await store.loadHistory(projectA)).toEqual(nothing)
    },

    "says what was written when, also after compacting and a restart": (
      store
    ) =>
      atTimes(async (setTime) => {
        const ana = writer(store)
        setTime(noon)
        const first = await ana.write((text) => text.insert(0, "secret plan"))
        setTime(noon + 9 * minute)
        const second = await ana.write((text) => text.delete(0, 7))
        setTime(noon + 30 * minute)
        const third = await ana.write((text) => text.insert(4, "s"))

        const check = async (opened: DocumentStore) => {
          const { parts, ...rest } = await opened.loadHistory(projectA)
          expect(rest).toEqual({ versions: [], completeSince: 0 })
          expect(textsOf(parts)).toEqual({ [second]: "plan", [third]: "plans" })
          expect(parts.map(({ update: _, ...part }) => part)).toEqual([
            {
              ...{ first, seq: second, user: null },
              ...{ start: noon, end: noon + 9 * minute },
            },
            {
              ...{ first: third, seq: third, user: null },
              ...{ start: noon + 30 * minute, end: noon + 30 * minute },
            },
          ])
          // The document itself forgets it.
          const doc = new Y.Doc({ gc: false })
          for (const { update } of parts) Y.applyUpdate(doc, update)
          expect(textWithDeleted(doc)).toBe("secret plans")
          expect(textOf((await opened.load(projectA)).updates)).toBe("plans")
        }
        await check(store)
        await ana.compact()
        await check(store)
        const { updates, cursor } = await store.load(projectA)
        expect(updates).toHaveLength(1)
        expect(cursor).toBe(third)
        await check(await harness.reopen(store))
      }),

    "goes on with the last window for ten minutes": (store) =>
      atTimes(async (setTime) => {
        const ana = writer(store)
        const texts: Record<number, string> = {}
        for (let i = 0; i < 6; i++) {
          setTime(noon + i * 4 * minute)
          const seq = await ana.write((text) => text.insert(i, String(i)))
          texts[seq] = ana.text()
          await ana.compact()
        }
        const { parts } = await store.loadHistory(projectA)
        expect(Object.values(textsOf(parts))).toEqual(["012", "012345"])
        expect(texts).toMatchObject(textsOf(parts))
        expect(parts.map(({ start, end }) => [start, end])).toEqual([
          [noon, noon + 8 * minute],
          [noon + 12 * minute, noon + 20 * minute],
        ])
        expect(parts[1]!.first).toBe(parts[0]!.seq + 1)
      }),

    "never takes the merged state for something new": async (store) => {
      const ana = writer(store)
      await ana.write((text) => text.insert(0, "one "))
      await ana.compact()
      await store.nameVersion(projectA, {
        ...{ id: versionId(1), name: "One", seq: null },
      })
      await ana.write((text) => text.insert(4, "two "))
      await ana.compact()
      const { parts } = await store.loadHistory(projectA)
      expect(parts).toHaveLength(2)
      const { structs } = Y.decodeUpdate(parts[1]!.update)
      expect(structs.map(({ length }) => length)).toEqual([4])
    },

    "gives only what came after a moment": (store) =>
      atTimes(async (setTime) => {
        const ana = writer(store)
        const write = (word: string) =>
          ana.write((text) => text.insert(text.length, word))
        setTime(noon)
        const one = await write("one ")
        const two = await write("two ")
        await ana.compact()
        setTime(noon + 20 * minute)
        const three = await write("three ")
        const four = await write("four ")
        const seqs = async (after: number) =>
          (await store.loadHistory(projectA, after)).parts.map(
            ({ first, seq }) => [first, seq]
          )
        const all = [
          [one, two],
          [three, four],
        ]
        expect(await seqs(0)).toEqual(all)
        // Inside of a window that is merged, and of one that is not.
        expect(await seqs(one)).toEqual(all)
        expect(await seqs(two)).toEqual([[three, four]])
        expect(await seqs(three)).toEqual([[four, four]])
        expect(await seqs(four)).toEqual([])
      }),

    "keeps named moments exact": async (store) => {
      const ana = writer(store)
      const texts: string[] = []
      for (const [i, word] of ["one ", "two ", "three "].entries()) {
        await ana.write((text) => text.insert(0, word))
        const version = { id: versionId(i), name: word, seq: null }
        const named = await store.nameVersion(projectA, version)
        const { cursor } = await store.load(projectA)
        expect(named).toMatchObject({
          ...version,
          seq: cursor,
          createdBy: null,
        })
        expect(Math.abs(named.createdAt - Date.now())).toBeLessThan(minute)
        texts.push(ana.text())
        await ana.write((text) => text.delete(0, 2))
      }
      const check = async (opened: DocumentStore) => {
        const { parts, versions } = await opened.loadHistory(projectA)
        const known = textsOf(parts)
        expect(versions.map(({ seq }) => known[seq])).toEqual(texts)
        expect(versions.map(({ name }) => name)).toEqual([
          ...["one ", "two ", "three "],
        ])
      }
      await check(store)
      await ana.compact()
      await check(store)
      await check(await harness.reopen(store))
    },

    "names the end of a merged window": async (store) => {
      const ana = writer(store)
      const write = () => ana.write((text) => text.insert(0, "x"))
      const seqs = [await write(), await write(), await write()]
      const name = async (id: number, seq: number) =>
        (
          await store.nameVersion(projectA, {
            ...{ id: versionId(id), name: "x", seq },
          })
        ).seq
      expect(await name(1, seqs[0]!)).toBe(seqs[0])
      await ana.compact()
      expect(await name(2, seqs[0]!)).toBe(seqs[0])
      expect(await name(3, seqs[1]!)).toBe(seqs[2])
      // A moment without an update of its own, after the last one.
      expect(await name(4, seqs[2]! + 1000)).toBe(seqs[2])
      await expect(name(5, 0)).rejects.toThrow()
    },

    "renames and deletes named versions": async (store) => {
      const ana = writer(store)
      await ana.write((text) => text.insert(0, "x"))
      const version = { id: versionId(1), name: "Draft", seq: null }
      const named = await store.nameVersion(projectA, version)
      // As when the answer got lost.
      const again = { ...version, name: "Other" }
      expect(await store.nameVersion(projectA, again)).toEqual(named)
      await store.nameVersion(projectA, { ...version, id: versionId(2) })
      await store.renameVersion(projectA, version.id, "Thèse 'final' 🙂")
      await store.deleteVersion(projectA, versionId(2))
      for (const opened of [store, await harness.reopen(store)]) {
        const { versions } = await opened.loadHistory(projectA)
        expect(versions).toEqual([{ ...named, name: "Thèse 'final' 🙂" }])
      }
    },

    "limits how many versions have names": async (store) => {
      const ana = writer(store)
      await ana.write((text) => text.insert(0, "x"))
      const name = (number: number) =>
        store.nameVersion(projectA, {
          ...{ id: versionId(number), name: "x", seq: null },
        })
      for (let i = 0; i < MAX_NAMED_VERSIONS; i++) await name(i)
      await expect(name(MAX_NAMED_VERSIONS)).rejects.toBeInstanceOf(
        TooManyVersionsError
      )
      await store.deleteVersion(projectA, versionId(7))
      await name(MAX_NAMED_VERSIONS)
      const { versions } = await store.loadHistory(projectA)
      expect(versions).toHaveLength(MAX_NAMED_VERSIONS)
    },

    "deletes the history with its document only": async (store) => {
      const version = { id: versionId(1), name: "x", seq: null }
      for (const project of [projectA, projectB]) {
        const ana = writer(store, project)
        await ana.write((text) => text.insert(0, "one"))
        await ana.compact()
        await ana.write((text) => text.insert(0, "two"))
        await store.nameVersion(project, version)
      }
      await store.delete(projectA)
      for (const opened of [store, await harness.reopen(store)]) {
        const gone = await opened.loadHistory(projectA)
        expect(gone).toEqual({ parts: [], versions: [], completeSince: 0 })
        const kept = await opened.loadHistory(projectB)
        expect(Object.values(textsOf(kept.parts)).at(-1)).toBe("twoone")
        expect(kept.versions).toHaveLength(1)
      }
    },

    "records nothing if nothing is to be kept": async (store) => {
      const ana = writer(store)
      await ana.write((text) => text.insert(0, "one secret"))
      await ana.compact()
      await store.nameVersion(projectA, {
        ...{ id: versionId(1), name: "x", seq: null },
      })
      await ana.write((text) => text.delete(3, 7))
      await ana.compact("nothing")
      const check = async (last: number, text: string) => {
        const history = await store.loadHistory(projectA)
        const { parts, versions, completeSince } = history
        expect(versions).toEqual([])
        expect(completeSince).toBe(parts[0]!.seq)
        expect(textsOf(parts)[last]).toBe(text)
        const doc = new Y.Doc({ gc: false })
        for (const { update } of parts) Y.applyUpdate(doc, update)
        expect(textWithDeleted(doc)).toBe(text)
      }
      await check((await store.load(projectA)).cursor, "one")
      // It can start later, from what is there.
      const last = await ana.write((text) => text.insert(3, " two"))
      await check(last, "one two")
      await ana.compact()
      await check(last, "one two")
    },

    "does not go on with content from before the history": (store) =>
      atTimes(async (setTime) => {
        setTime(noon)
        const ana = writer(store)
        const write = () => ana.write((text) => text.insert(0, "x"))
        const cursor = await write()
        await ana.compact("nothing")
        for (const i of [1, 2]) {
          setTime(noon + i * minute)
          const seq = await write()
          await ana.compact()
          const { parts, completeSince } = await store.loadHistory(projectA)
          expect(completeSince).toBe(cursor)
          expect(parts.map(({ first, seq }) => [first, seq])).toEqual([
            [cursor, cursor],
            [cursor + 1, seq],
          ])
        }
      }),

    "does not go on with a part that was folded": (store) =>
      atTimes(async (setTime) => {
        setTime(noon)
        const ana = writer(store)
        const write = () => ana.write((text) => text.insert(0, "x"))
        // All of it in one window, which is folded up to its end.
        const first = await ana.write((text) =>
          text.insert(0, "word ".repeat(TEST_HISTORY_BYTES / 4))
        )
        const cursor = await ana.write((text) => text.delete(0, text.length))
        await ana.compact()
        await vi.waitFor(async () =>
          expect((await store.loadHistory(projectA)).completeSince).toBe(cursor)
        )
        for (const i of [1, 2]) {
          setTime(noon + i * minute)
          const seq = await write()
          await ana.compact()
          const { parts, completeSince } = await store.loadHistory(projectA)
          expect(completeSince).toBe(cursor)
          expect(parts.map(({ first, seq }) => [first, seq])).toEqual([
            [first, cursor],
            [cursor + 1, seq],
          ])
          expect(textsOf(parts)[seq]).toBe(ana.text())
        }
      }),

    "keeps what a compaction cannot read": async (store) => {
      await store.append(projectA, bytes(9, 9))
      await store.append(projectA, bytes(8, 8))
      const { cursor } = await store.load(projectA)
      await expect(
        store.compact(projectA, cursor, bytes(1), "history")
      ).rejects.toThrow()
      await expect(store.loadHistory(projectA)).rejects.toThrow()
      expect(await updates(store)).toEqual([
        [9, 9],
        [8, 8],
      ])
    },

    "does not fold what would hardly get smaller": (store) =>
      atTimes(async (setTime) => {
        const ana = writer(store)
        const texts: Record<number, string> = {}
        const steps = 12
        for (let i = 0; i < steps; i++) {
          setTime(noon + i * 2 * WINDOW_MS)
          const word = `${i} `.repeat(TEST_HISTORY_BYTES / 20)
          texts[await ana.write((text) => text.insert(0, word))] = ana.text()
          await ana.compact()
        }
        await settled()
        const { parts, completeSince } = await store.loadHistory(projectA)
        expect(completeSince).toBe(0)
        expect(textsOf(parts)).toEqual(texts)
        const size = parts.reduce((sum, { update }) => sum + update.length, 0)
        expect(size).toBeGreaterThan(1.2 * TEST_HISTORY_BYTES)

        // It tries again once there is something to win.
        for (let i = 0; i < steps; i++) {
          setTime(noon + (steps + i) * 2 * WINDOW_MS)
          const passage = "passage ".repeat(TEST_HISTORY_BYTES / 4)
          await ana.write((text) => text.insert(0, passage))
          await ana.write((text) => text.delete(0, passage.length))
          await ana.compact()
        }
        await vi.waitFor(async () => {
          const { completeSince } = await store.loadHistory(projectA)
          expect(completeSince).toBeGreaterThan(0)
        })
        const after = await store.loadHistory(projectA)
        expect(Object.values(textsOf(after.parts)).at(-1)).toBe(ana.text())
      }),

    "forgets a vain attempt when the history is folded": (store) =>
      atTimes(async (setTime) => {
        const { grow, isFolded } = largeHistory(store, setTime)
        await grow("typing", 2)
        await settled()
        await grow("typing", 0.1)
        await settled()
        expect(await isFolded()).toBe(0)
        for (let i = 0; i < 45 && !(await isFolded()); i++) {
          await grow("passages", 0.1)
          await settled(10)
        }
        await vi.waitFor(async () =>
          expect(await isFolded()).toBeGreaterThan(0)
        )
        await settled()
        const first = await isFolded()
        // Far less than a quarter of all.
        await grow("passages", 0.6)
        await vi.waitFor(async () =>
          expect(await isFolded()).toBeGreaterThan(first)
        )
      }),

    ...Object.fromEntries(
      [
        ["compacting without a history", "nothing", true],
        ["a deletion", "delete", true],
        ["compacting without a history in the middle", "nothing", false],
        ["a deletion in the middle", "delete", false],
      ].map(([what, how, waits]) => [
        `folds again after ${what as string} of an attempt`,
        (store: DocumentStore) =>
          atTimes(async (setTime) => {
            const before = largeHistory(store, setTime)
            // The first attempt comes with the last window.
            await before.grow("typing", 0.8)
            await before.grow("typing", 3, 1)
            if (waits) await settled()
            if (how === "delete") await store.delete(projectA)
            else await before.startAnew()
            const { cursor } = await store.load(projectA)
            const { grow, isFolded } =
              how === "delete" ? largeHistory(store, setTime) : before
            await grow("passages", 1.7)
            // One that was in the middle ends here at the latest.
            await settled()
            await grow("passages", 0.1)
            await vi.waitFor(async () =>
              expect(await isFolded()).toBeGreaterThan(cursor)
            )
          }),
      ])
    ),

    "folds the oldest half of a large history": (store) =>
      atTimes(async (setTime) => {
        const ana = writer(store)
        const kept = new Map<number, string>()
        const all = new Map<number, string>()
        const steps = 60
        for (let i = 0; i < steps; i++) {
          setTime(noon + i * 2 * WINDOW_MS)
          // Each comes and goes, and leaves a little.
          await ana.write((text) => text.insert(0, `${i} `.repeat(150)))
          const seq = await ana.write((text) => text.delete(3, text.length - 9))
          all.set(seq, ana.text())
          if (i % 7 === 3) {
            const id = versionId(i)
            await store.nameVersion(projectA, { id, name: "x", seq: null })
            kept.set(seq, ana.text())
          }
          await ana.compact()
        }
        const sizeOf = (parts: readonly HistoryPart[]) =>
          parts.reduce((sum, { update }) => sum + update.length, 0)
        // It can happen some time later.
        await vi.waitFor(async () => {
          const { parts } = await store.loadHistory(projectA)
          expect(sizeOf(parts)).toBeLessThan(1.3 * TEST_HISTORY_BYTES)
        })
        for (const opened of [store, await harness.reopen(store)]) {
          const history = await opened.loadHistory(projectA)
          const { parts, versions, completeSince } = history
          expect(parts.length).toBeLessThan(steps)
          expect(completeSince).toBeGreaterThan(0)
          const texts = textsOf(parts)
          for (const [seq, text] of kept) expect(texts[seq]).toBe(text)
          for (const [seq, text] of all) {
            if (seq > completeSince) expect(texts[seq]).toBe(text)
          }
          for (const [seq, text] of Object.entries(texts)) {
            expect(text).toBe(all.get(Number(seq)))
          }
          expect(versions).toHaveLength(kept.size)
          expect(textOf((await opened.load(projectA)).updates)).toBe(ana.text())
        }
      }),
  })
}

export function blobStoreContract(harness: BlobStoreHarness): ContractCase[] {
  const listed = async (store: BlobStore) => {
    const blobs: StoredBlob[] = []
    for await (const blob of store.list()) blobs.push(blob)
    return blobs
  }

  return casesFor(harness, {
    "reads as empty at first": async (store) => {
      const hash = await hashContent(bytes(1))
      expect(await store.get(hash)).toBeNull()
      expect(await store.has(hash)).toBe(false)
      expect(await listed(store)).toEqual([])
      await store.delete(hash)
    },

    "names content by its SHA-256": async (store) => {
      // "abc", from the SHA-256 standard.
      expect(await store.put(bytes(97, 98, 99))).toBe(
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
      )
    },

    "returns every byte, also after a restart": async (store) => {
      const content = Uint8Array.from({ length: 70_000 }, (_, i) => i * 7)
      const hash = await store.put(content)
      const empty = await store.put(bytes())
      for (const opened of [store, await harness.reopen(store)]) {
        // Compares hashes, because a diff of 70,000 numbers helps nobody.
        expect(await hashContent((await opened.get(hash))!)).toBe(hash)
        expect(await opened.has(hash)).toBe(true)
        expect(plain(await opened.get(empty))).toEqual([])
      }
    },

    "keeps one copy of equal content": async (store) => {
      await Promise.all([store.put(bytes(1, 2)), store.put(bytes(1, 2))])
      await store.put(bytes(1, 2))
      const blobs = await listed(store)
      expect(blobs.map((blob) => blob.size)).toEqual([2])
    },

    "lists every file": async (store) => {
      const hashes = [
        await store.put(bytes(1)),
        await store.put(bytes(1, 2)),
        await store.put(bytes(1, 2, 3)),
      ]
      const blobs = await listed(store)
      expect(blobs.map((blob) => blob.hash).sort()).toEqual(hashes.sort())
      expect(blobs.map((blob) => blob.size).sort()).toEqual([1, 2, 3])
    },

    "renews the time when content is stored again": async (store) => {
      await store.put(bytes(1))
      const [before] = await listed(store)
      const wait = 2 * (harness.clockStepMs ?? 5)
      await new Promise<void>((resolve) => setTimeout(resolve, wait))
      await store.put(bytes(1))
      const [after] = await listed(store)
      expect(after!.storedAt).toBeGreaterThan(before!.storedAt)
      // Catches seconds passed off as milliseconds, not a slow clock.
      const drift = Math.abs(after!.storedAt - Date.now())
      expect(drift).toBeLessThan(24 * 60 * 60 * 1000)
    },

    "deletes only the named file": async (store) => {
      const gone = await store.put(bytes(1))
      const kept = await store.put(bytes(2))
      await store.delete(gone)
      expect(await store.has(gone)).toBe(false)
      expect(await store.get(gone)).toBeNull()
      expect(plain(await store.get(kept))).toEqual([2])
    },

    "refuses to return a damaged file": async (store) => {
      const hash = await store.put(bytes(1, 2, 3))
      await harness.damage(store, hash)
      await expect(store.get(hash)).rejects.toThrow()
    },

    "keeps its own copy of content": async (store) => {
      const mine = bytes(1, 2)
      const hash = await store.put(mine)
      mine.fill(9)
      const read = (await store.get(hash))!
      expect(plain(read)).toEqual([1, 2])
      read.fill(9)
      expect(plain(await store.get(hash))).toEqual([1, 2])
    },
  })
}

// Neither DOM nor Node types here. Both provide this.
declare function setTimeout(callback: () => void, ms: number): unknown
