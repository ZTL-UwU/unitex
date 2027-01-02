import {
  badUrls,
  chinesePdf,
  helveticaPdf,
  hostilePdf,
  hostileSvg,
} from "./preview-files.ts"
import { expect, kinds, type PreviewPage, test } from "./preview.ts"

// Otherwise one worker runs all the formats long after its neighbours finish.
test.describe.configure({ mode: "parallel" })

const state = ({ page }: PreviewPage) =>
  page.evaluate(() => samplePreview.preview.getState())

for (const kind of kinds) {
  test.describe(kind, () => {
    test("shows the change to a reader on page 1", async ({ openPreview }) => {
      const preview = await openPreview(kind)
      const before = await preview.box(1)
      for (const step of ["edit", "grow", "insert"] as const) {
        const old = await preview.page.evaluate(() => look(300))
        await preview.page.evaluate((step) => samplePreview.go(step), step)
        await preview.settled()
        if (step === "edit") {
          expect(await preview.page.evaluate(() => look(300))).not.toBe(old)
        }
        if (step === "grow") {
          const { height } = await preview.box(1)
          expect(height).toBeGreaterThan(before.height * 1.1)
        }
      }
      // The reader still sees the page that was the first.
      await expect(
        preview.page.getByRole("textbox", { name: "Page number" })
      ).toHaveValue("2")
    })

    test("links go where they say, and are not jumps", async ({
      openPreview,
      context,
    }) => {
      const preview = await openPreview(kind)
      const { page, links } = preview
      const web = links.and(page.getByTitle("https://example.org/tides"))
      await web.click()
      await web.click({ modifiers: ["ControlOrMeta"] })
      await web.click({ button: "middle" })
      await web.focus()
      await page.keyboard.press("Enter")
      await links.and(page.getByTitle("mailto:tides@example.org")).click()
      expect(await page.evaluate(() => samplePreview.openedLinks)).toEqual([
        ...Array.from({ length: 4 }, () => "https://example.org/tides"),
        "mailto:tides@example.org",
      ])

      await links
        .and(page.getByRole("link", { name: "Link to another place" }))
        .first()
        .click()
      await expect.poll(async () => (await state(preview)).page).toBe(59)
      const view = (await preview.pages.boundingBox())!
      const { y, height } = await preview.box(60)
      const heading = y + (height * 75) / 842
      expect(heading).toBeGreaterThan(view.y)
      expect(heading).toBeLessThan(view.y + 30)

      expect(await page.evaluate(() => samplePreview.clicks)).toEqual([])
      expect(context.pages()).toHaveLength(1)
      expect(page.url()).toContain("/sample.html")
    })
  })
}

// How the viewer scrolls and zooms does not depend on the format, so these use
// the three that the engines in the browser send.
for (const kind of ["bitmap", "drawn", "typst"] as const) {
  test.describe(kind, () => {
    test("editing page 1 does not move a reader on page 60", async ({
      openPreview,
    }) => {
      const preview = await openPreview(kind)
      const { page } = preview
      // Without the end of page 59, whose printed number changes too.
      await preview.scrollTo(60, 74)
      const { x, y, width, height } = await preview.box(60)
      const view = (await preview.pages.boundingBox())!
      const seen = y - view.y + height * 0.9
      // Not the page number at the top, which does change.
      const clip = { x, y: view.y, width, height: seen }
      const before = await page.screenshot({ clip })

      for (const step of ["edit", "grow", "insert"] as const) {
        await page.evaluate(
          async ({ step, seen }) => {
            // Looks at every frame, because old pages must stay until the new
            // ones are ready.
            globalThis.looks = new Set([look(seen)])
            const watch = () => {
              looks.add(look(seen))
              frame = requestAnimationFrame(watch)
            }
            let frame = requestAnimationFrame(watch)
            await samplePreview.go(step)
            await new Promise((resolve) => setTimeout(resolve, 800))
            cancelAnimationFrame(frame)
          },
          { step, seen: Math.floor(seen) }
        )
        await preview.settled()
        expect(await page.evaluate(() => looks.size), step).toBe(1)
        expect((await page.screenshot({ clip })).equals(before), step).toBe(
          true
        )
        const number = step === "insert" ? 61 : 60
        expect(await preview.box(number), step).toEqual({ x, y, width, height })
        const input = page.getByRole("textbox", { name: "Page number" })
        await expect(input).toHaveValue(String(number))
      }
    })

    test("zooms around the pointer, and is sharp after it", async ({
      openPreview,
    }) => {
      const preview = await openPreview(kind)
      const { page } = preview
      await preview.scrollTo(30)
      const before = await preview.box(30)
      const pointer = { x: before.x + 150, y: before.y + 300 }
      const place = async () => {
        const { x, y, width } = await preview.box(30)
        return [(pointer.x - x) / width, (pointer.y - y) / width]
      }
      const old = await place()
      await page.mouse.move(pointer.x, pointer.y)
      await page.keyboard.down("Control")
      for (let i = 0; i < 3; i++) await page.mouse.wheel(0, -40)
      await page.keyboard.up("Control")
      await expect
        .poll(async () => (await preview.box(30)).width / before.width)
        .toBeGreaterThan(2)
      await preview.settled()

      const now = await place()
      expect(now[0]).toBeCloseTo(old[0]!, 2)
      expect(now[1]).toBeCloseTo(old[1]!, 2)
      await expect.poll(() => density(preview)).toBeCloseTo(1, 2)
    })

    test("holds little memory while scrolling through all pages", async ({
      openPreview,
    }) => {
      // The recorded documents have 100 pages.
      const preview = await openPreview(kind, "&pages=400")
      const { page } = preview
      const most = await page.evaluate(async () => {
        const box = document.querySelector(".preview-pages")!
        const most = { drawings: 0, pixels: 0, sheets: 0 }
        const step = Math.max(500, box.scrollHeight / 250)
        for (let top = 0; top < box.scrollHeight; top += step) {
          box.scrollTop = top
          await new Promise(requestAnimationFrame)
          const drawings = [...box.querySelectorAll("canvas, img")]
          const pixels = drawings.reduce((sum, element) => {
            const isCanvas = element instanceof HTMLCanvasElement
            return sum + (isCanvas ? element.width * element.height : 0)
          }, 0)
          const sheets = box.querySelectorAll("[role=group]").length
          most.drawings = Math.max(most.drawings, drawings.length)
          most.pixels = Math.max(most.pixels, pixels)
          most.sheets = Math.max(most.sheets, sheets)
        }
        return most
      })
      expect(most.drawings).toBeGreaterThan(0)
      expect(most.sheets).toBeLessThanOrEqual(8)
      expect(most.drawings).toBeLessThanOrEqual(8)
      expect(most.pixels).toBeLessThan(8e6)
      await preview.settled()
      expect((await state(preview)).page).toBeGreaterThan(90)
      expect(await openBitmaps(preview)).toBe(0)
    })
  })
}

test("a click on a page reports the place", async ({ openPreview }) => {
  const preview = await openPreview("bitmap")
  const { page } = preview
  await preview.scrollTo(7)
  const { x, y, width } = await preview.box(7)
  const scale = width / 595.28
  const [left, top] = [x + 100 * scale, y + 700 * scale]
  await page.mouse.click(left, top)
  const clicks = () => page.evaluate(() => samplePreview.clicks)
  await expect.poll(async () => (await clicks()).length).toBe(1)
  const [click] = await clicks()
  expect(click!.page).toBe(6)
  // The mouse is on whole pixels, which are larger than points here.
  expect(Math.abs(click!.x - 100)).toBeLessThan(1 / scale)
  expect(Math.abs(click!.y - 700)).toBeLessThan(1 / scale)

  // A drag is no jump, and neither is a click beside a page.
  await page.mouse.move(left, top)
  await page.mouse.down()
  await page.mouse.move(left + 60, top + 20)
  await page.mouse.up()
  await page.mouse.click(x - 8, top)
  expect(await clicks()).toHaveLength(1)
})

/** Pixels of the drawing for each pixel of the page, in the middle of the view. */
function density({ pages }: PreviewPage): Promise<number> {
  return pages.evaluate((box) => {
    const { x, y, width, height } = box.getBoundingClientRect()
    const [left, top] = [x + width / 2, y + height / 2]
    const drawings = [...box.querySelectorAll("canvas, img")].filter((item) => {
      const box = item.getBoundingClientRect()
      return (
        box.left <= left &&
        box.right >= left &&
        box.top <= top &&
        box.bottom >= top
      )
    })
    const drawing = drawings.at(-1)!
    // An SVG is sharp at every size.
    if (!(drawing instanceof HTMLCanvasElement)) return 1
    return drawing.width / drawing.getBoundingClientRect().width
  })
}

/** Bitmaps that nobody has closed. A closed one has no size. */
const openBitmaps = ({ page }: PreviewPage) =>
  page.evaluate(
    () => samplePreview.bitmaps.filter(({ width }) => width > 0).length
  )

test.describe("on a sharp screen", () => {
  test.use({ deviceScaleFactor: 3 })
  for (const kind of ["bitmap", "drawn", "typst"] as const) {
    test(`${kind} stays within its memory at the highest zoom`, async ({
      openPreview,
    }) => {
      const preview = await openPreview(kind)
      const { page } = preview
      expect(await density(preview)).toBeCloseTo(3, 1)
      await page.evaluate(() => samplePreview.preview.setZoom(5))
      await preview.settled()
      await preview.pages.evaluate((box) => box.scrollBy(300, 1200))
      await preview.settled()
      const pixels = await preview.pages.evaluate((box) =>
        [...box.querySelectorAll("canvas")].map((c) => c.width * c.height)
      )
      expect(Math.max(0, ...pixels)).toBeLessThanOrEqual(2 ** 24 * 1.01)
      const total = pixels.reduce((a, b) => a + b, 0)
      expect(total).toBeLessThanOrEqual(2 ** 26 * 1.01)
      // It draws the part in view alone. An engine's bitmaps cannot.
      if (kind !== "bitmap") {
        await expect.poll(() => density(preview)).toBeCloseTo(3, 1)
      }
    })
  }
})

test("every bitmap is closed", async ({ openPreview }) => {
  const preview = await openPreview("bitmap")
  const { page } = preview
  for (const step of ["edit", "grow", "insert", "edit"] as const) {
    // Not waiting, so that drawings are overtaken by the next change.
    await page.evaluate(async (step) => {
      samplePreview.preview.setZoom(0.5 + Math.random())
      await samplePreview.go(step)
      samplePreview.preview.goToPage(Math.round(Math.random() * 90))
    }, step)
  }
  await preview.settled()
  await page.evaluate(() => {
    samplePreview.preview.setZoom(2)
    void samplePreview.go("grow")
    samplePreview.preview.dispose()
    void samplePreview.go("insert")
  })
  await page.waitForTimeout(500)
  expect(
    await page.evaluate(() => samplePreview.bitmaps.length)
  ).toBeGreaterThan(20)
  expect(await openBitmaps(preview)).toBe(0)
})

test("a late drawing of an older page is not shown", async ({
  openPreview,
}) => {
  const preview = await openPreview("bitmap")
  const { page } = preview
  const look = async () => {
    await preview.scrollTo(1)
    await preview.pages.evaluate((box) => (box.scrollLeft = 0))
    return page.evaluate(() => globalThis.look(300))
  }
  await page.evaluate(() => samplePreview.preview.setZoom(1))
  await preview.settled()
  await page.evaluate(() => samplePreview.go("edit"))
  await preview.settled()
  const edited = await look()

  await page.evaluate(() => samplePreview.go("start"))
  await page.evaluate(() => samplePreview.preview.setZoom(0.5))
  await preview.settled()
  // The engine draws this one slowly, and the page changes meanwhile.
  await page.evaluate(async () => {
    samplePreview.drawTime = 600
    samplePreview.preview.setZoom(1)
    await new Promise((resolve) => setTimeout(resolve, 300))
    samplePreview.drawTime = 5
    await samplePreview.go("edit")
  })
  await page.waitForTimeout(700)
  expect(await look()).toBe(edited)
})

test("an SVG cannot run, load or change anything", async ({ openPreview }) => {
  const preview = await openPreview("svg")
  const { page } = preview
  await page.evaluate(
    ({ svgs, urls }) =>
      samplePreview.preview.show({
        kind: "svg-pages",
        full: true,
        complete: true,
        incomplete: false,
        pageCount: svgs.length,
        pages: svgs.map((svg, page) => ({
          page,
          version: page,
          width: 300,
          height: 300,
          svg,
          links: [...urls, "https://example.org/fine"].map((url, i) => ({
            box: { x: 0, y: i * 20, width: 100, height: 15 },
            to: { url },
          })),
          destinations: [],
        })),
      }),
    { svgs: [hostileSvg("#00ff00"), hostileSvg("#0000ff")], urls: badUrls }
  )
  await expect.poll(async () => (await state(preview)).pageCount).toBe(2)
  await preview.settled()

  // Its own drawing is there, with its own colours in spite of the same ids.
  const colorAt = async (number: number, x: number) => {
    const box = await preview.box(number)
    const clip = {
      x: box.x + (box.width * x) / 300,
      y: box.y + box.height / 3,
      width: 1,
      height: 1,
    }
    const png = (await page.screenshot({ clip })).toString("base64")
    return page.evaluate(async (png) => {
      const image = new Image()
      image.src = `data:image/png;base64,${png}`
      await image.decode()
      const context = new OffscreenCanvas(1, 1).getContext("2d")!
      context.drawImage(image, 0, 0)
      return [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)]
    }, png)
  }
  expect(await colorAt(1, 100)).toEqual([0, 255, 0])
  expect(await colorAt(1, 200)).toEqual([0, 255, 0])
  await preview.pages.evaluate((box) => (box.scrollTop = 1e6))
  await preview.settled()
  expect(await colorAt(2, 100)).toEqual([0, 0, 255])
  expect(await colorAt(2, 200)).toEqual([0, 0, 255])

  // Only the good link is there. The fixture fails on any outside request.
  await expect(preview.sheet(2).locator("a")).toHaveCount(1)
  await expect(preview.pages.locator("svg, iframe, script, form")).toHaveCount(
    0
  )
  await expect(page.locator("body")).toBeVisible()
  expect(await page.evaluate(() => "hacked" in globalThis)).toBe(false)
})

test("a PDF cannot run or send anything", async ({ openPreview }) => {
  const preview = await openPreview("pdf")
  const { page } = preview
  const fonts: string[] = []
  page.on("request", (request) => {
    if (/\.(ttf|pfb)$/.test(request.url())) fonts.push(request.url())
  })
  page.on("dialog", () => expect(null, "a dialog").not.toBeNull())
  await page.evaluate(
    (data) =>
      samplePreview.preview.show({ kind: "pdf", data: new Uint8Array(data) }),
    hostilePdf()
  )
  await expect.poll(async () => (await state(preview)).pageCount).toBe(1)
  await preview.settled()
  await expect(preview.pages.getByText("Hello from a PDF")).toHaveCount(1)
  await expect(preview.links).toHaveCount(1)
  await expect(preview.links).toHaveAttribute(
    "href",
    "https://example.org/fine"
  )
  await expect(preview.pages.locator("input, form, iframe")).toHaveCount(0)
  expect(await page.evaluate(() => "hacked" in globalThis)).toBe(false)
  // The fixture has checked that this is our own origin.
  expect(fonts.length).toBeGreaterThan(0)
})

test("a PDF without its fonts gets ours", async ({ openPreview }) => {
  const preview = await openPreview("pdf")
  const { page } = preview
  const fonts = new Set<string>()
  page.on("request", (request) => {
    const font = /(Liberation\w+-[A-Za-z]+)-[\w-]+\.ttf$/.exec(request.url())
    if (font) fonts.add(font[1]!)
  })
  await page.evaluate(
    (data) =>
      samplePreview.preview.show({ kind: "pdf", data: new Uint8Array(data) }),
    helveticaPdf()
  )
  await expect(preview.pages.getByText("Größe 0.25 fig")).toHaveCount(4)
  await preview.settled()
  expect([...fonts].sort()).toEqual([
    "LiberationSans-Bold",
    "LiberationSans-BoldItalic",
    "LiberationSans-Italic",
    "LiberationSans-Regular",
  ])
})

test("a PDF gets the files that PDF.js needs for it", async ({
  openPreview,
}) => {
  const preview = await openPreview("pdf")
  const { page } = preview
  const files = new Set<string>()
  page.on("response", (response) => {
    const file = /([^/]+)-[\w-]{8}\.(?:bcmap|pfb)$/.exec(response.url())
    if (file && response.ok()) files.add(file[1]!)
  })
  await page.evaluate(
    (data) =>
      samplePreview.preview.show({ kind: "pdf", data: new Uint8Array(data) }),
    chinesePdf()
  )
  await expect(preview.pages.getByText("投币")).toHaveCount(1)
  await expect(preview.pages.getByText("αβγ")).toHaveCount(1)
  await preview.settled()
  expect([...files].sort()).toEqual([
    "Adobe-GB1-UCS2",
    "FoxitSymbol",
    "UniGB-UCS2-H",
  ])
})

for (const [kind, start, selection] of [
  ["pdf", "Mixing was strongest", "strongest on the late ebb"],
  [
    "drawn",
    "Between spring and neap tide the efficiency changed",
    "neap tide the efficiency",
  ],
] as const) {
  test(`text of ${kind} can be selected by dragging and with a double click`, async ({
    openPreview,
  }) => {
    const preview = await openPreview(kind)
    const { page } = preview
    const line = preview.sheet(1).getByText(start)
    const { x, y, width, height } = (await line.boundingBox())!
    await page.mouse.move(x + 1, y + height / 2)
    await page.mouse.down()
    await page.mouse.move(x + width / 2, y + height / 2, { steps: 5 })
    // Below the last line there is no text. The selection must not jump.
    await page.mouse.move(x + width - 1, y + height / 2 + 1, { steps: 5 })
    await page.mouse.up()
    const selected = () => page.evaluate(() => String(getSelection()))
    expect(await selected()).toContain(selection)
    expect(await selected()).not.toContain("Tidal")
    // This click only takes the selection away.
    await page.mouse.click(x, y + 150)
    expect(await selected()).toBe("")
    const clicks = () => page.evaluate(() => samplePreview.clicks.length)
    expect(await clicks()).toBe(0)
    // The first click jumps at once. The second one selects the word.
    await page.mouse.dblclick(x + 10, y + height / 2)
    expect((await selected()).trim()).toBe(start.split(" ")[0])
    expect(await clicks()).toBe(1)
  })
}

test("shows a place and marks it for a moment", async ({ openPreview }) => {
  const preview = await openPreview("typst")
  const { page } = preview
  await page.evaluate(() =>
    samplePreview.preview.showLocation({
      page: 41,
      x: 80,
      y: 600,
      width: 200,
      height: 12,
    })
  )
  const mark = preview.pages.locator(".preview-mark")
  await expect(mark).toBeVisible()
  const view = (await preview.pages.boundingBox())!
  const sheet = await preview.box(42)
  const box = (await mark.boundingBox())!
  expect(box.y).toBeGreaterThan(view.y)
  expect(box.y + box.height).toBeLessThan(view.y + view.height)
  const scale = sheet.width / 595.28
  expect(box.x + box.width / 2 - sheet.x).toBeCloseTo(180 * scale, 0)
  expect(box.y + box.height / 2 - sheet.y).toBeCloseTo(606 * scale, 0)
  await expect(mark).toHaveCount(0)

  // It is in view now, so showing it again does not scroll.
  await page.evaluate(() =>
    samplePreview.preview.showLocation({
      page: 41,
      x: 80,
      y: 640,
      width: 0,
      height: 0,
    })
  )
  await expect(mark).toBeVisible()
  expect((await preview.box(42)).y).toBe(sheet.y)
})

test.describe("a broken renderer", () => {
  test.use({ expectedError: /^panicked at/ })
  test("starts again after the Typst renderer has failed", async ({
    openPreview,
  }) => {
    const preview = await openPreview("typst")
    const { page } = preview
    await page.evaluate(() => samplePreview.go("edit"))
    await preview.scrollTo(60, 100)
    const before = await preview.box(60)
    const look = () => page.evaluate(() => globalThis.look(300))
    const old = await look()
    await page.evaluate(() =>
      samplePreview.preview.show({
        kind: "typst-vector",
        full: false,
        data: new Uint8Array(100),
      })
    )
    await expect
      .poll(() => page.evaluate(() => samplePreview.fullPreviews))
      .toBe(2)
    await preview.settled()
    expect(await preview.box(60)).toEqual(before)
    expect(await look()).toBe(old)
    // The new renderer goes on with changes.
    await page.evaluate(() => samplePreview.go("grow"))
    await preview.scrollTo(1)
    const [tall, usual] = [await preview.box(1), before]
    expect(tall.height).toBeGreaterThan(usual.height * 1.1)
  })
})

test("gives up after some failures, and tries again when asked", async ({
  page,
  openSample,
}) => {
  await openSample("preview-stopped")
  await expect(page.getByText("The preview stopped working")).toBeVisible()
  const tries = () => page.evaluate(() => samplePreview.fullPreviews)
  const first = await tries()
  expect(first).toBeLessThanOrEqual(4)
  await expect(
    page.getByRole("group", { name: "Page 1", exact: true }).locator("canvas")
  ).toBeVisible()
  await page.getByRole("button", { name: "Try again" }).click()
  await expect.poll(tries).toBeGreaterThan(first)
})

test("the controls show and change page and zoom", async ({ openPreview }) => {
  const preview = await openPreview("svg")
  const { page } = preview
  const number = page.getByRole("textbox", { name: "Page number" })
  await number.fill("60")
  await number.press("Enter")
  await expect.poll(async () => (await state(preview)).page).toBe(59)
  await number.fill("nonsense")
  await number.press("Enter")
  await expect(number).toHaveValue("60")
  await number.fill("5000")
  await number.press("Enter")
  await expect(number).toHaveValue("100")

  const controls = page.getByRole("group", { name: "Page and zoom" })
  const zoom = controls.getByRole("button", { name: /^Zoom:/ })
  const fitWidth = controls.getByRole("button", { name: "Fit width" })
  await expect(fitWidth).toHaveAttribute("aria-pressed", "true")
  await controls.getByRole("button", { name: "Zoom in" }).click()
  await expect(zoom).toHaveText("75%")
  await expect(fitWidth).toHaveAttribute("aria-pressed", "false")
  await controls.getByRole("button", { name: "Zoom out" }).click()
  await expect(zoom).toHaveText("50%")
  await zoom.click()
  await page.getByRole("menuitemradio", { name: "Fit page" }).click()
  await page.evaluate(() => samplePreview.preview.goToPage(99))
  const view = (await preview.pages.boundingBox())!
  const sheet = await preview.box(100)
  expect(
    Math.max(sheet.height / view.height, sheet.width / view.width)
  ).toBeGreaterThan(0.9)
  expect(sheet.y).toBeGreaterThan(view.y)
  expect(sheet.y + sheet.height).toBeLessThan(view.y + view.height)
  await expect(fitWidth).toHaveAttribute("aria-pressed", "false")

  await fitWidth.click()
  await expect(fitWidth).toHaveAttribute("aria-pressed", "true")
  expect((await preview.box(100)).width / view.width).toBeGreaterThan(0.9)

  await preview.pages.focus()
  await page.keyboard.press("Control+0")
  await expect
    .poll(async () => (await preview.box(100)).width / view.width)
    .toBeGreaterThan(0.9)
  await page.keyboard.press("Control+-")
  await expect(zoom).toHaveText("50%")
  await page.keyboard.press("Control+=")
  await expect(zoom).toHaveText("75%")

  // The browser scrolls with the usual keys.
  await page.keyboard.press("Home")
  await expect(number).toHaveValue("1")
  await page.keyboard.press("PageDown")
  await expect(number).toHaveValue("2")
})

for (const [name, width, count] of [
  ["a phone", 390, 6],
  // "Fit width" is only in the menu.
  ["the narrowest panel", 1000, 5],
] as const) {
  test(`the bar over the pages fits into ${name}`, async ({
    page,
    openPreview,
  }) => {
    await page.setViewportSize({ width, height: 844 })
    const open = openPreview("svg")
    if (width === 390) {
      await page.getByRole("button", { name: "Preview", exact: true }).click()
    }
    const preview = await open
    if (width !== 390) {
      const handle = page.getByRole("separator", { name: "Resize preview" })
      const { x, y } = (await handle.boundingBox())!
      await page.mouse.move(x + 2, y + 200)
      await page.mouse.down()
      await page.mouse.move(width - 270, y + 200, { steps: 5 })
      await page.mouse.up()
      await preview.settled()
    }
    const view = (await preview.pages.boundingBox())!
    if (width !== 390) expect(view.width).toBeLessThan(300)
    const controls = page.getByRole("group", { name: "Page and zoom" })
    const bar = (await controls.boundingBox())!
    expect(bar.x).toBe(view.x)
    expect(bar.width).toBe(view.width)
    // One row, with nothing cut off.
    const parts = await controls.locator("input, button:visible").all()
    expect(parts).toHaveLength(count)
    let end = bar.x
    for (const part of parts) {
      const box = (await part.boundingBox())!
      expect(box.x).toBeGreaterThanOrEqual(end)
      expect(box.y).toBeGreaterThanOrEqual(bar.y)
      expect(box.y + box.height).toBeLessThan(bar.y + bar.height)
      end = box.x + box.width
    }
    expect(end).toBeLessThan(bar.x + bar.width)
    await controls.getByRole("button", { name: /^Zoom:/ }).click()
    await expect(
      page.getByRole("menuitemradio", { name: "Fit width" })
    ).toBeVisible()
    await page.keyboard.press("Escape")

    const below = async (number: number) =>
      (await preview.box(number)).y - bar.y - bar.height
    expect(await below(1)).toBeGreaterThan(0)
    // The same after going to a page and changing its size.
    await preview.scrollTo(60)
    expect(await below(60)).toBeGreaterThan(0)
    await page.evaluate(() => samplePreview.preview.setZoom("page"))
    await preview.settled()
    expect(await below(60)).toBeGreaterThan(0)

    // A place right below the bar is not well in view.
    await page.evaluate(() => samplePreview.preview.setZoom("width"))
    await preview.scrollTo(60, 150)
    await page.evaluate(() =>
      samplePreview.preview.showLocation({
        page: 59,
        x: 80,
        y: 170 / ((samplePreview.preview.getState().zoomFactor * 96) / 72),
        width: 100,
        height: 12,
      })
    )
    const mark = (await preview.pages.locator(".preview-mark").boundingBox())!
    expect(mark.y).toBeGreaterThan(bar.y + bar.height + 100)
  })
}

test("the bar lines up with the file tabs, and stays without pages", async ({
  page,
  openPreview,
  openSample,
}) => {
  const controls = page.getByRole("group", { name: "Page and zoom" })
  const tabs = page.getByRole("tablist", { name: "Open files" })
  const looks = (element: Element) => {
    const { borderBottom, backgroundColor } = getComputedStyle(element)
    const { y, height } = element.getBoundingClientRect()
    return { y, height, borderBottom, backgroundColor }
  }
  const preview = await openPreview("svg")
  const bar = await controls.evaluate(looks)
  expect(bar).toEqual(await tabs.evaluate(looks))
  // The zoom is in the middle.
  const [first, last] = await Promise.all(
    ["Zoom out", "Fit width"].map((name) =>
      controls.getByRole("button", { name }).boundingBox()
    )
  )
  const { x, width } = (await controls.boundingBox())!
  const middle = (first!.x + last!.x + last!.width) / 2
  expect(Math.abs(middle - x - width / 2)).toBeLessThan(1)
  // It takes its own space, so that it can cover no page.
  const view = (await preview.pages.boundingBox())!
  expect(view.y).toBe(bar.y + bar.height)
  expect((await preview.box(1)).y).toBeGreaterThan(view.y)

  for (const state of ["first-preview", "engine-failed", "empty-project"]) {
    await openSample(state)
    expect(await controls.evaluate(looks), state).toEqual(bar)
    await expect(controls.getByRole("textbox")).toHaveCount(0)
    for (const button of await controls.getByRole("button").all()) {
      await expect(button).toBeDisabled()
    }
  }
})

test("two fingers zoom around their middle", async ({ openPreview }) => {
  const preview = await openPreview("bitmap")
  const { page } = preview
  const before = await preview.box(1)
  const middle = { x: before.x + 200, y: before.y + 200 }
  const client = await page.context().newCDPSession(page)
  const touch = (
    type: "touchStart" | "touchMove" | "touchEnd",
    apart?: number
  ) =>
    client.send("Input.dispatchTouchEvent", {
      type,
      touchPoints:
        apart === undefined
          ? []
          : [
              { ...middle, x: middle.x - apart, id: 1 },
              { ...middle, x: middle.x + apart, id: 2 },
            ],
    })
  await touch("touchStart", 50)
  for (const apart of [60, 80, 100]) await touch("touchMove", apart)
  await touch("touchEnd")
  const now = await preview.box(1)
  // The first move only tells how far apart the fingers are.
  expect(now.width / before.width).toBeCloseTo(100 / 60, 1)
  expect((middle.x - now.x) / now.width).toBeCloseTo(200 / before.width, 2)
  expect((middle.y - now.y) / now.width).toBeCloseTo(200 / before.width, 2)
})

test("keeps the place when the panel changes its width", async ({
  openPreview,
}) => {
  const preview = await openPreview("bitmap")
  const { page } = preview
  await preview.scrollTo(60, 200)
  const place = async () => {
    const view = (await preview.pages.boundingBox())!
    const { y, width } = await preview.box(60)
    return (view.y - y) / width
  }
  const before = await place()
  for (const width of [1000, 1600, 1280]) {
    await page.setViewportSize({ width, height: 800 })
    await expect.poll(place).toBeCloseTo(before, 2)
  }
})

test("keeps the place while the panel is hidden", async ({
  page,
  openPreview,
}) => {
  await page.setViewportSize({ width: 390, height: 800 })
  const open = openPreview("typst")
  await page.getByRole("button", { name: "Preview", exact: true }).click()
  const preview = await open
  await preview.scrollTo(60, 100)
  const before = await preview.box(60)
  await page.getByRole("button", { name: "Editor", exact: true }).click()
  await expect(preview.pages).toBeHidden()
  await page.evaluate(() => samplePreview.go("edit"))
  await page.evaluate(() => samplePreview.go("grow"))
  await page.evaluate(() => samplePreview.go("insert"))
  await page.waitForTimeout(500)
  await page.getByRole("button", { name: "Preview", exact: true }).click()
  await preview.settled()
  expect(await preview.box(61)).toEqual(before)
})

test("says that text may be missing", async ({ page, openSample }) => {
  await openSample("incomplete")
  const notice = page.getByRole("status").filter({ hasText: "may be missing" })
  await expect(notice).toBeVisible()
  await expect(
    notice.getByRole("button", { name: "Download PDF" })
  ).toBeVisible()
})
