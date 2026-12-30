import { expect, test } from "vitest"

import { typstText } from "./typst-text.ts"

const run = (text: string, y = -60, width = 200) =>
  `<g class="typst-text" transform="scale(0.0625,-0.0625)"><use x="0" y="0" href="#g/a"/><g transform="scale(16,-16)"><foreignObject x="0" y="${y}" width="${width}" height="80"><h5:div class="tsel" style="font-size: 80px">${text}</h5:div></foreignObject></g></g>`

test("finds the text of each page and where it is", () => {
  const svg = `<svg class="typst-doc" viewBox="0 0 100 220">
    <g class="typst-page" transform="translate(0, 0)" data-page-width="100">
      <g transform="translate(10,20)"><g transform="translate(5,0)">${run("a &lt; b &amp; c&#x21;")}</g></g>
      <g transform="translate(10,50)"><path d="M 0 0"/>${run("  ")}</g>
    </g>
    <g class="typst-page" transform="translate(0, 110)">
      <g transform="translate(10,20)">${run("next")}</g>
    </g></svg>`
  expect(typstText(svg)).toEqual([
    { page: 0, x: 15, y: 20 - 60, width: 200, height: 80, text: "a < b & c!" },
    { page: 1, x: 10, y: 20 - 60, width: 200, height: 80, text: "next" },
  ])
})

test("text that is turned gets the box around it", () => {
  const svg = `<svg><g class="typst-page"><g transform="translate(50,50) rotate(-90)">${run("up")}</g></g></svg>`
  const [{ x, y, width, height } = { x: 0, y: 0, width: 0, height: 0 }] =
    typstText(svg)
  expect([x, y, width, height].map(Math.round)).toEqual([-10, -150, 80, 200])
})

test("without pages there is no text", () => {
  expect(typstText("<svg></svg>")).toEqual([])
})
