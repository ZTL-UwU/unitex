import { describe, expect, test } from "vitest"

import { safeUrl, typstLinks } from "./links.ts"

describe("safeUrl", () => {
  test.each([
    ["https://example.org/a?b#c", "https://example.org/a?b#c"],
    ["HTTP://example.org", "http://example.org/"],
    ["mailto:a@example.org", "mailto:a@example.org"],
    // What the browser would make of it, so that nothing is hidden.
    [
      "https://example.org\\@other.example",
      "https://example.org/@other.example",
    ],
  ])("%s may be opened", (url, expected) => {
    expect(safeUrl(url)).toBe(expected)
  })

  test.each([
    "javascript:alert(1)",
    " \u0001JaVaScRiPt:alert(1)",
    "java\nscript:alert(1)",
    "data:text/html,x",
    "file:///etc/passwd",
    "blob:https://example.org/x",
    "vscode://x",
    "example.org",
    "/path",
    "//example.org",
    "#place",
    "",
  ])("%j may not", (url) => {
    expect(safeUrl(url)).toBeNull()
  })
})

const link = (attributes: string) =>
  `<a class="typst-content-link" ${attributes} style="font-size: 0px; left: calc(var(--data-text-width) * 10.5); top: calc(var(--data-text-height) * 20); width: calc(var(--data-text-width) * 30); height: calc(var(--data-text-height) * 4);"></a>`

/** Its renderer only runs in a browser: `e2e/preview.spec.ts` clicks real ones. */
describe("typstLinks", () => {
  const box = { x: 10.5, y: 20, width: 30, height: 4 }

  test("reads the address as the document has it", () => {
    const html = link('href="https://example.org/?a=1&amp;b=&#x27;2&#39;"')
    expect(typstLinks(html)).toEqual([
      { box, to: { url: "https://example.org/?a=1&b='2'" } },
    ])
  })

  test("reads a place in the document", () => {
    const html = link(
      'href="#" onclick="handleTypstLocation(this, 3, 70.5, -2); return false"'
    )
    expect(typstLinks(html)).toEqual([
      { box, to: { location: { page: 2, x: 70.5, y: -2 } } },
    ])
  })

  test("runs nothing and takes nothing else for a place", () => {
    const html = link(
      'href="#" onclick="handleTypstLocation(this, alert(1), 0, 0); return false"'
    )
    expect(typstLinks(html)).toEqual([])
    expect(typstLinks('<a class="typst-content-link" href="x"></a>')).toEqual(
      []
    )
    expect(
      typstLinks("&lt;a class=&quot;typst-content-link&quot;&gt;")
    ).toEqual([])
  })
})
