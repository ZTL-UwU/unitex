import { expect, test } from "vitest"

import { parseLink, shorten } from "./link.ts"

const address = (text: string) => {
  const link = parseLink(text)
  return link.kind === "refused" ? link.reason : link.address
}

test("takes websites, and shows the address that opens", () => {
  expect(parseLink("https://typst.app:443/docs?a=b#c")).toEqual({
    kind: "website",
    address: "https://typst.app/docs?a=b#c",
    site: "https://typst.app",
  })
  expect(parseLink("HTTP://Example.com:8080")).toMatchObject({
    address: "http://example.com:8080/",
    site: "http://example.com:8080",
  })
  // The first letter is Cyrillic.
  expect(address("https://аpple.com/")).toBe("https://xn--pple-43d.com/")
  // Would turn the text around it.
  expect(address("https://a.example/\u202Egnp.exe?\u2066#\u200B")).toBe(
    "https://a.example/%E2%80%AEgnp.exe?%E2%81%A6#%E2%80%8B"
  )
  expect(address("https://a.example/a\nb\u0000c")).toBe(
    "https://a.example/ab%00c"
  )
})

test("refuses everything else", () => {
  for (const text of [
    "file:///etc/passwd",
    "javascript:alert(1)",
    "data:text/html,hi",
    "app://unitex/",
    "ssh://example.com",
    "https://a.\u202Eexample/",
    "https://",
    "typst.app",
    "",
    "mailto:",
    "mailto:?subject=Hi",
    "mailto:nobody",
    "mailto:-attach@example.com",
    "mailto:a@example.com%0D%0ABcc:b@example.com",
    "mailto:'a@example.com",
    "mailto:a@example.com?body=%",
  ]) {
    expect(address(text), text).toBe("kind")
  }
  for (const text of [
    "https://bank.example@evil.example/",
    "https://:x@evil.example/",
  ]) {
    expect(address(text), text).toBe("deceiving")
  }
  for (const text of [
    `https://example.com/${"a".repeat(2000)}`,
    // Escaping makes it longer.
    `mailto:a@example.com?body=${"'".repeat(1000)}`,
  ]) {
    expect(address(text)).toBe("too-long")
  }
})

test("takes only people, subject and text for a mail", () => {
  expect(address("mailto:a.b+c@example.com,d@example.com")).toBe(
    "mailto:a.b%2Bc@example.com,d@example.com"
  )
  expect(address("mailto:o'connor@example.com, d@example.com")).toBe(
    "mailto:o%27connor@example.com,d@example.com"
  )
  expect(
    address(
      "mailto:a@example.com?Subject=1+1%0D%0ABcc:%20b&attach=/etc/passwd" +
        "&body=Hi%0A',attachment='x%26cc=y%00&bcc=c@example.com&cc=d@e.com"
    )
  ).toBe(
    "mailto:a@example.com?subject=1%2B1%20Bcc%3A%20b" +
      "&body=Hi%0D%0A%27%2Cattachment%3D%27x%26cc%3Dy"
  )
})

test("shortens a long address in its middle, and never its site", () => {
  const site = `https://${"long.".repeat(40)}example`
  const long = `${site}/${"a".repeat(1000)}/end`
  const shown = shorten(long, site)
  expect(shown.length).toBeLessThan(400)
  expect(shown.startsWith(`${site}/aaa`)).toBe(true)
  expect(shown).toMatch(/a…a+\/end$/)
  expect(shorten(`${site}/a`, site)).toBe(`${site}/a`)
})
