import { expect, test } from "vitest"

import { isLinkFrom, parseServerAddress } from "./server-address.ts"

test.each([
  ["papers.example", "https://papers.example"],
  ["  papers.example/  ", "https://papers.example"],
  ["https://Papers.Example:443/", "https://papers.example"],
  ["papers.example:8443", "https://papers.example:8443"],
  ["https://papers.example/server/projects/1?a#b", "https://papers.example"],
  ["192.168.1.5", "https://192.168.1.5"],
  ["bücher.example", "https://xn--bcher-kva.example"],
  ["localhost:3000", "http://localhost:3000"],
  ["127.0.0.1:3000", "http://127.0.0.1:3000"],
  ["[::1]:3000", "http://[::1]:3000"],
  ["http://127.1", "http://127.0.0.1"],
  ["https://localhost", "https://localhost"],
])("%j is %s", (text, origin) => {
  expect(parseServerAddress(text)).toEqual({ origin })
})

test.each([
  "",
  "two words",
  "ftp://papers.example",
  "file:///etc/passwd",
  "javascript://papers.example/%0aalert(1)",
  "https://bank.example@evil.example",
  "bank.example:password@evil.example",
  "https://",
  "http:/papers.example",
  "https:papers.example",
  `https://papers.example/${"a".repeat(2000)}`,
])("%j is no address", (text) => {
  expect(parseServerAddress(text)).toEqual({ problem: "address" })
})

test.each([
  "http://papers.example",
  "http://192.168.1.5:3000",
  "http://localhost.evil.example",
  "http://127.0.0.1.evil.example",
  "http://0.0.0.0:3000",
  "http://127.0.0.2",
])("%j could be read on its way", (text) => {
  expect(parseServerAddress(text)).toEqual({ problem: "insecure" })
})

test.each([
  ["https://papers.example", "https://files.example/a?b", true],
  ["https://papers.example", "https://192.168.1.5/a", true],
  ["https://papers.example", "http://files.example/a", false],
  ["https://papers.example", "http://localhost:9000/a", false],
  ["http://localhost:3000", "http://127.0.0.1:9000/a", true],
  ["http://localhost:3000", "https://files.example/a", true],
  ["http://localhost:3000", "http://files.example/a", false],
  ["http://localhost:3000", "file:///etc/passwd", false],
])("%s may send the app to %s: %s", (origin, link, may) => {
  expect(isLinkFrom(origin, new URL(link))).toBe(may)
})
