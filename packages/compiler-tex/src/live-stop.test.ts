import { Candidates } from "./plan.ts"
import { describe, expect, test } from "vitest"
import {
  OnlineStopIndex,
  reconstructAuxiliary,
  type IndexedPage,
} from "./live-stop.ts"
import type { StepResult, PageEvent, RecordEvent, RecordRow } from "./types.ts"

function makePage(
  number: number,
  rows: RecordRow[],
  options?: {
    missing?: string[]
    risks?: number
    boundaryLo?: number
    writes?: PageEvent["writes"]
  }
): IndexedPage {
  const page: PageEvent = {
    number,
    missing: options?.missing ?? [],
    callbacks: [],
    links: [],
    destinations: [],
    unsupported: [],
    reads: [],
    writes: options?.writes ?? [],
  }
  const record: RecordEvent = {
    auxLines: [],
    risks: options?.risks ?? 3,
    streams: [],
    rows,
    boundary: {
      key: 0,
      flags: 0,
      lo: options?.boundaryLo ?? 100,
      hi: 0,
    },
  }
  return {
    number,
    checkpointId: number,
    page,
    record,
    openStack: [],
  }
}

const project = new Map()
const policy = { auditedLuaAndCallbacks: true }
const tail = {
  close: { keys: [], risks: 0 },
  missing: [],
  reads: [],
  auxLines: [],
  unsupported: [],
  callbacks: [],
  links: [],
  destinations: [],
}
const exit = { reason: "end", status: 0, reasons: ["end"], tail }

describe("OnlineStopIndex", () => {
  test("updates incoming reads and values only in the replayed interval", () => {
    const first = makePage(1, [{ key: "value", flags: 6, lo: 1, hi: 0 }])
    const middle = makePage(2, [{ key: "value", flags: 6, lo: 2, hi: 0 }], {
      missing: ["before"],
    })
    const last = makePage(3, [{ key: "value", flags: 1, lo: 0, hi: 0 }])
    const previous = new OnlineStopIndex(
      [first, middle, last],
      [],
      exit,
      project
    )
    const next = previous.splice(
      [first, makePage(2, [], { missing: ["after"] })],
      2,
      project
    )
    expect(next.valueAt("value", 2)).toBe(1n)
    expect(next.isLiveAfter("value", 1)).toBe(true)
    expect(next.isLiveAfter("before", 1)).toBe(false)
    expect(next.isLiveAfter("after", 1)).toBe(true)
    expect(next.pages[2]).toBe(last)
  })

  test("temporary bindings pass the incoming value on to later pages and close", () => {
    const key = "scratch"
    const row = (flags: number, lo = 1) => ({ key, flags, lo, hi: 0 })
    const first = makePage(1, [row(6)])
    const changed = makePage(1, [row(6, 2)])
    for (const flags of [0, 4]) {
      const temporary = makePage(2, [row(flags)])
      const through = [first, temporary, makePage(3, [])]
      const decide = (later: number, closing: string[] = []) => {
        const index = new OnlineStopIndex(
          [...through, makePage(4, later ? [row(later)] : [])],
          [],
          { ...exit, tail: { ...tail, close: { keys: closing, risks: 0 } } },
          project
        )
        return index
          .beginRun(0, project, policy)
          .observePage(1, changed.page, changed.record, [], true)
      }
      expect(decide(0).stop).toBe(true)
      expect(decide(1).blocker).toBe("key scratch")
      expect(decide(0, [key]).blocker).toBe("key scratch")
      expect(decide(3).blocker).toBe("key scratch")
      expect(decide(2, [key]).stop).toBe(true)
    }
  })

  test("allows stop when differing name is never read later, blocks when live or flag 8", () => {
    const oldPages = [
      makePage(1, [{ key: "dormant", flags: 6, lo: 1, hi: 0 }]),
      makePage(2, [{ key: "live", flags: 6, lo: 10, hi: 0 }]),
      makePage(3, [{ key: "live", flags: 1, lo: 10, hi: 0 }]),
      makePage(4, [], { missing: ["laterMissing"] }),
    ]
    const index = new OnlineStopIndex(oldPages, [], exit, project)

    // Changing `dormant` on page 1 can stop at page 1 (returns differing: ["dormant"]).
    const s1 = index.beginRun(0, project, policy)
    const d1 = s1.observePage(
      1,
      oldPages[0]!.page,
      {
        ...oldPages[0]!.record,
        rows: [{ key: "dormant", flags: 6, lo: 99, hi: 0 }],
      },
      oldPages[0]!.openStack,
      true
    )
    expect(d1.stop).toBe(true)
    expect(d1.differing.map((d) => d.key)).toEqual(["dormant"])

    // Changing `live` on page 2 is blocked because page 3 reads it.
    const s2 = index.beginRun(1, project, policy)
    const d2 = s2.observePage(
      2,
      oldPages[1]!.page,
      {
        ...oldPages[1]!.record,
        rows: [{ key: "live", flags: 6, lo: 20, hi: 0 }],
      },
      oldPages[1]!.openStack,
      true
    )
    expect(d2.stop).toBe(false)
    expect(d2.blocker).toBe("key live")

    // Defining `laterMissing` on page 1 is blocked because page 4 has a failed lookup on it!
    const s3 = index.beginRun(0, project, policy)
    const d3 = s3.observePage(
      1,
      oldPages[0]!.page,
      {
        ...oldPages[0]!.record,
        rows: [{ key: "laterMissing", flags: 6, lo: 5, hi: 0 }],
      },
      oldPages[0]!.openStack,
      true
    )
    expect(d3.stop).toBe(false)
    expect(d3.blocker).toBe("key laterMissing")

    // Changing a flag-8 table/font key is always blocked.
    const s4 = index.beginRun(0, project, policy)
    const d4 = s4.observePage(
      1,
      oldPages[0]!.page,
      {
        ...oldPages[0]!.record,
        rows: [{ key: 0xc0000001, flags: 15, lo: 7, hi: 0 }],
      },
      oldPages[0]!.openStack,
      true
    )
    expect(d4.stop).toBe(false)
    expect(d4.blocker).toBe(`key ${0xc0000001}`)
  })

  test("reconstructs auxiliary files across spliced writes and truncations", () => {
    const enc = (s: string) => new TextEncoder().encode(s)
    const aux = reconstructAuxiliary(
      [
        {
          writes: [
            { path: "/doc/main.aux", generation: 1, truncate: true },
            { path: "/doc/main.aux", generation: 1, at: 0, bytes: enc("A") },
          ],
        },
        {
          writes: [
            { path: "/doc/main.aux", generation: 1, at: 1, bytes: enc("B") },
          ],
        },
      ],
      [{ path: "/doc/main.aux", generation: 1, at: 2, bytes: enc("C") }]
    )
    expect(new TextDecoder().decode(aux.get("/doc/main.aux")!)).toBe("ABC")
  })
})

test("closing reads and failed lookups count beyond the last page", () => {
  const index = new OnlineStopIndex(
    [],
    [],
    {
      ...exit,
      tail: { ...tail, close: { keys: ["foo"], risks: 0 }, missing: ["bar"] },
    },
    project
  )
  expect(index.isLiveAfter("foo", 0)).toBe(true)
  expect(index.isLiveAfter("bar", 0)).toBe(true)
})

test("zero is a value and a saved definition carries a line dependency", () => {
  const key = 0x80030001
  const first = makePage(1, [])
  const second = makePage(2, [
    { key: "alias", flags: (2 << 16) | 6, lo: 4, hi: 3 },
  ])
  const third = makePage(3, [{ key: "alias", flags: 1, lo: 4, hi: 3 }])
  const index = new OnlineStopIndex([first, second, third], [], exit, project)
  const decision = index
    .beginRun(0, project, policy)
    .observePage(
      1,
      first.page,
      { ...first.record, rows: [{ key, flags: 6, lo: 0, hi: 0 }] },
      first.openStack,
      true
    )
  expect(decision.stop).toBe(false)
})

test("an auxiliary change blocks reuse through a later file probe", () => {
  const first = makePage(1, [])
  const later = makePage(2, [])
  const index = new OnlineStopIndex(
    [first, { ...later, page: { ...later.page, reads: ["x.aux"] } }],
    [],
    exit,
    project
  )
  const decision = index.beginRun(0, project, policy).observePage(
    1,
    {
      ...first.page,
      writes: [{ path: "x.aux", truncate: true, generation: 1 }],
    },
    first.record,
    first.openStack,
    true
  )
  expect(decision.blocker).toBe("readback x.aux")
})

test("incomplete records, untrusted effects and failed exits never authorize a splice", () => {
  const first = makePage(1, []),
    next = makePage(2, [])
  const allowed = (
    old = first,
    end: StepResult = exit,
    newRecord = first.record,
    audited = true
  ) => {
    const index = new OnlineStopIndex([old, next], [], end, project)
    return index
      .beginRun(0, project, { auditedLuaAndCallbacks: audited })
      .observePage(1, first.page, newRecord, [], true).stop
  }
  expect(allowed()).toBe(true)
  expect(allowed(first, exit, first.record, false)).toBe(false)
  expect(allowed(first, { ...exit, status: 1 })).toBe(false)
  expect(allowed(first, { ...exit, tail: undefined })).toBe(false)
  expect(allowed(first, { ...exit, tail: { ...tail, close: undefined } })).toBe(
    false
  )
  expect(allowed(first, { ...exit, tail: { ...tail, reads: undefined } })).toBe(
    false
  )
  expect(
    allowed(first, {
      ...exit,
      tail: { ...tail, close: { keys: [], risks: 1024 } },
    })
  ).toBe(false)
  expect(
    allowed({ ...first, page: { ...first.page, unsupported: ["action"] } })
  ).toBe(false)
  for (const record of [
    { ...first.record, boundary: undefined },
    { ...first.record, rows: undefined },
    { ...first.record, risks: 4 },
  ]) {
    expect(allowed({ ...first, record })).toBe(false)
    expect(allowed(first, exit, record)).toBe(false)
  }
})
test.each(["stream", "later", "closing"])(
  "a changed file with a %s reader blocks reuse",
  (where) => {
    const path = "/doc/data.txt"
    const first = makePage(1, []),
      next = makePage(2, [])
    const record = {
      ...first.record,
      streams: where === "stream" ? [{ stream: 2, path, readAt: 0 }] : [],
    }
    const index = new OnlineStopIndex(
      [
        { ...first, record },
        {
          ...next,
          page: { ...next.page, reads: where === "later" ? [path] : [] },
        },
      ],
      [],
      { ...exit, tail: { ...tail, reads: where === "closing" ? [path] : [] } },
      project
    )
    const changed = new Map([
      [path, { bytes: new Uint8Array([1]), byteInput: true, starts: [] }],
    ])
    expect(
      index
        .beginRun(0, changed, policy)
        .observePage(1, first.page, record, [], true).blocker
    ).toBe("readback " + path)
  }
)

test("compares all writes since the last matching boundary before readback", () => {
  const path = "/doc/references.brf"
  const writes = [{ path, generation: 1, truncate: true }]
  const first = makePage(1, [], { writes })
  const second = makePage(2, [])
  const index = new OnlineStopIndex(
    [first, second, makePage(3, [])],
    [],
    { ...exit, tail: { ...tail, reads: [path] } },
    project
  )
  for (const generation of [1, 2]) {
    const session = index.beginRun(0, project, policy)
    const page = { ...first.page, writes: [{ ...writes[0]!, generation }] }
    session.observePage(1, page, first.record, [], false, 0)
    expect(
      session.observePage(2, second.page, second.record, [], true).stop
    ).toBe(generation === 1)
  }
})

test("matches the stream positions before consuming a candidate", () => {
  const at = (number: number, readAt: number) => {
    const p = makePage(number, [])
    return {
      ...p,
      lua: "same",
      lines: new Map(),
      record: { ...p.record, streams: [{ path: "x.aux", stream: 2, readAt }] },
    }
  }
  const old = [at(1, 10), at(2, 20), at(3, 30)]
  expect(new Candidates(old).candidate(0, at(1, 20))).toEqual({ onto: 2 })
})

test("a rejected stop does not scan the remaining pages again", () => {
  let visits = 0
  const count = 1000,
    key = 0x80030001
  const old = Array.from({ length: count }, (_, i) => {
    const p = makePage(i + 1, i === 0 ? [{ key, flags: 6, lo: 1, hi: 0 }] : [])
    return {
      ...p,
      record: {
        ...p.record,
        get rows() {
          visits++
          return p.record.rows
        },
      },
    }
  })
  const path = "part.tex"
  const index = new OnlineStopIndex(
    old,
    [],
    { ...exit, tail: { ...tail, reads: [path] } },
    new Map([[path, { bytes: new Uint8Array(), starts: [] }]])
  )
  const run = index.beginRun(0, project, policy)
  for (const p of old.slice(0, -1)) {
    const record =
      p.number === 1
        ? { ...p.record, rows: [{ key, flags: 6, lo: 2, hi: 0 }] }
        : p.record
    expect(run.observePage(p.number, p.page, record, [], true).blocker).toBe(
      "readback " + path
    )
  }
  expect(visits).toBeLessThan(count * 20)
})

test("an edit that never matches a boundary only indexes old pages once", () => {
  let visited = 0
  const count = 1000
  const old = Array.from({ length: count }, (_, i) => ({
    ...makePage(i + 1, []),
    get openStack() {
      visited++
      return []
    },
    lua: "same",
    lines: new Map(),
  }))
  const current = {
    ...old[0]!,
    record: makePage(1, [], { boundaryLo: 200 }).record,
  }
  const candidates = new Candidates(old)
  for (let i = 0; i < count; i++)
    expect(candidates.candidate(0, current)).toEqual({ blocker: "boundary" })
  expect(visited).toBeLessThan(count * 5)
})

test("line dependencies pass through saved values until overwritten", () => {
  const key = 0x80030002
  const first = makePage(1, [{ key, flags: 6, lo: 1, hi: 0 }])
  const saved = makePage(2, [
    { key: "saved", flags: 6 | (1 << 18), lo: 7, hi: 0 },
  ])
  const final = makePage(3, [])
  const index = new OnlineStopIndex(
    [first, saved, final],
    [],
    { ...exit, tail: { ...tail, close: { risks: 0, keys: ["saved"] } } },
    project
  )
  const run = index.beginRun(0, project, policy)
  expect(
    run.observePage(
      1,
      first.page,
      { ...first.record, rows: [{ key, flags: 6, lo: 2, hi: 0 }] },
      [],
      true
    ).blocker
  ).toBe("shift")
  expect(index.suffix.usesLine(2, key)).toBe(false)
})
