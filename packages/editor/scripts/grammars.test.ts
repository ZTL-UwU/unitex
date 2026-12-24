import fs from "node:fs"
import path from "node:path"
import { describe, expect, test } from "vitest"

import {
  buildAll,
  parseNotice,
  resolveGrammars,
  type NoticeEntry,
} from "./grammars.ts"

const editorDir = path.resolve(import.meta.dirname, "..")

const grammar = (name: string, license?: string, embedded?: string[]) => ({
  name,
  source: `https://example.com/${name}.json`,
  license,
  licenseUrl: license ? `https://example.com/${name}/LICENSE` : undefined,
  embedded,
})

const noticeMap = (
  items: Record<string, { spdx?: string; licenseUrl?: string; text?: string }>
) =>
  new Map<string, NoticeEntry>(
    Object.entries(items).map(([name, entry]) => [
      `${name}.json`,
      {
        spdx: entry.spdx,
        licenseUrl: entry.licenseUrl ?? `https://example.com/${name}/LICENSE`,
        text: entry.text ?? `Copyright Example\n${entry.spdx ?? ""}`,
      },
    ])
  )

test("generated grammars.ts and THIRD_PARTY_NOTICES.txt are up to date", () => {
  const { grammarsSource, noticesText } = buildAll()
  expect(fs.readFileSync(path.join(editorDir, "src/grammars.ts"), "utf8")).toBe(
    grammarsSource
  )
  expect(
    fs.readFileSync(path.join(editorDir, "THIRD_PARTY_NOTICES.txt"), "utf8")
  ).toBe(noticesText)
})

describe("licence checks", () => {
  test("stops on a missing grammar", () => {
    expect(() =>
      resolveGrammars(["missing"], [grammar("latex", "MIT")], noticeMap({}))
    ).toThrow(/missing/i)
  })

  test.each(["GPL-3.0", "LGPL-2.1", "AGPL-3.0-only", "GNU"])(
    "stops on a %s grammar",
    (license) => {
      expect(() =>
        resolveGrammars(
          ["bad"],
          [grammar("bad", license)],
          noticeMap({ bad: { spdx: license } })
        )
      ).toThrow(/forbidden/i)
    }
  )

  test("stops on a grammar with no licence", () => {
    expect(() =>
      resolveGrammars(["unlicensed"], [grammar("unlicensed")], noticeMap({}))
    ).toThrow(/no licence/i)
  })

  test("stops on an unapproved licence", () => {
    expect(() =>
      resolveGrammars(
        ["other"],
        [grammar("other", "ISC")],
        noticeMap({ other: { spdx: "ISC" } })
      )
    ).toThrow(/unapproved/i)
  })

  test("stops when index and NOTICE contradict each other", () => {
    expect(() =>
      resolveGrammars(
        ["clash"],
        [grammar("clash", "MIT")],
        noticeMap({ clash: { spdx: "Apache-2.0" } })
      )
    ).toThrow(/contradicts NOTICE/i)

    expect(() =>
      resolveGrammars(["clash"], [grammar("clash", "MIT")], noticeMap({}))
    ).toThrow(/no entry in NOTICE/i)

    expect(() =>
      resolveGrammars(
        ["clash"],
        [grammar("clash")],
        noticeMap({ clash: { spdx: "MIT" } })
      )
    ).toThrow(/NOTICE lists/i)
  })

  test("includes only one level of listed embedded languages", () => {
    const notices = parseNotice(`
header
================================================================================
Files:   a.json, b.json
License: https://example.com/LICENSE
SPDX:    MIT
--------------------------------------------------------------------------------
MIT License
`)
    const resolved = resolveGrammars(
      ["a", "b"],
      [
        {
          name: "a",
          source: "https://example.com/a",
          license: "MIT",
          licenseUrl: "https://example.com/LICENSE",
          embedded: ["b", "c", "a"],
        },
        {
          name: "b",
          source: "https://example.com/b",
          license: "MIT",
          licenseUrl: "https://example.com/LICENSE",
          embedded: ["c"],
        },
      ],
      notices
    )
    expect(resolved.map(({ name, embeds }) => ({ name, embeds }))).toEqual([
      { name: "a", embeds: ["b"] },
      { name: "b", embeds: [] },
    ])
  })
})
