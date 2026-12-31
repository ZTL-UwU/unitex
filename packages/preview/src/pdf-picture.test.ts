import { createElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { PdfPicture } from "./pdf-picture.tsx"

let box: HTMLElement
let root: Root
const onError = vi.fn<() => void>()

beforeEach(() => {
  onError.mockClear()
  box = document.createElement("div")
  // The classes of Tailwind that it needs.
  box.innerHTML = `<style>
    [data-pdf] { overflow-y: auto }
    [data-pdf] canvas { display: block; width: 100%; height: 100% }
  </style><div></div>`
  box.style.width = "400px"
  document.body.append(box)
  root = createRoot(box.querySelector("div")!)
})
afterEach(() => {
  root.unmount()
  box.remove()
})

const show = (data: Uint8Array) =>
  root.render(createElement(PdfPicture, { data, label: "Image plot", onError }))
const sheets = () => [...box.querySelectorAll<HTMLElement>("[role=img]")]
/** The pages that have a drawing, from 0. */
const drawn = () =>
  sheets().flatMap((sheet, i) => (sheet.querySelector("canvas") ? i : []))
const canvas = (page: number) => sheets()[page]!.querySelector("canvas")!

test("shows one page as wide as its place, also in a new width", async () => {
  const data = pdf(1, 200, 100)
  const size = data.length
  show(data)
  await expect.poll(drawn).toEqual([0])
  // The file is still needed, for example to download it.
  expect(data).toHaveLength(size)
  const place = box.querySelector("[data-pdf]")!
  expect(place.clientHeight).toBe(200)
  expect(place.hasAttribute("tabindex")).toBe(false)
  expect(canvas(0).getBoundingClientRect().width).toBe(400)
  expect(canvas(0).width).toBe(Math.round(400 * devicePixelRatio))
  expect(sheets()[0]!.getAttribute("aria-label")).toBe("Image plot")

  box.style.width = "240px"
  await expect
    .poll(() => canvas(0).width)
    .toBe(Math.round(240 * devicePixelRatio))
  expect(place.clientHeight).toBe(120)
})

test("keeps a tall page whole", async () => {
  show(pdf(1, 100, 1000))
  await expect.poll(drawn).toEqual([0])
  const place = box.querySelector("[data-pdf]")!
  expect(place.clientHeight).toBeLessThanOrEqual(innerHeight * 0.7 + 1)
  expect(place.scrollHeight).toBe(place.clientHeight)
})

test("scrolls through more pages, and draws only those near the view", async () => {
  show(pdf(12, 200, 200))
  await expect.poll(drawn).toContain(0)
  const place = box.querySelector<HTMLElement>("[data-pdf]")!
  expect(place.tabIndex).toBe(0)
  expect(place.clientHeight).toBeLessThanOrEqual(innerHeight * 0.7 + 1)
  expect(sheets()).toHaveLength(12)
  expect(sheets()[11]!.getAttribute("aria-label")).toBe("Image plot, 12/12")
  expect(drawn()).not.toContain(11)

  place.scrollTo(0, place.scrollHeight)
  await expect.poll(drawn).toContain(11)
  expect(drawn()).not.toContain(0)
})

test("tells if the file is broken", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {})
  show(new TextEncoder().encode("not a PDF"))
  await expect.poll(() => onError.mock.calls.length).toBe(1)
  vi.restoreAllMocks()
})

/** Pages of one size in points, each with a black box. */
function pdf(count: number, width: number, height: number): Uint8Array {
  const pages = Array.from({ length: count }, (_, i) => i + 4)
  const content = "10 10 50 50 re f"
  const objects = [
    "<</Type/Catalog/Pages 2 0 R>>",
    `<</Type/Pages/Count ${count}/Kids[${pages.map((n) => `${n} 0 R`).join(" ")}]>>`,
    `<</Length ${content.length}>>stream\n${content}\nendstream`,
    ...pages.map(
      () =>
        `<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${width} ${height}]/Contents 3 0 R>>`
    ),
  ]
  let file = "%PDF-1.7\n"
  const places = objects.map((object, i) => {
    const place = file.length
    file += `${i + 1} 0 obj${object}endobj\n`
    return `${String(place).padStart(10, "0")} 00000 n \n`
  })
  const start = file.length
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${places.join("")}`
  file += `trailer<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${start}\n%%EOF`
  return new TextEncoder().encode(file)
}
