/**
 * Runs the renderer of typst.ts. It has a worker of its own because a panic in
 * it breaks the whole WebAssembly instance and can leave a promise that never
 * settles. Ending the worker is the only clean way out of that.
 *
 * Not called "typst-worker": the server gives a file of that name the policy of
 * the compiler, under which this one could load nothing.
 *
 * Every message waits for the one before it: the renderer refuses new data
 * while it draws.
 */
import init, {
  RenderPageImageOptions,
  type RenderSession,
  TypstRendererBuilder,
} from "@myriaddreamin/typst-ts-renderer"
import wasmUrl from "@myriaddreamin/typst-ts-renderer/wasm?url"

import { typstLinks } from "../state/links.ts"
import { findPage, similarity, textParts } from "../state/match.ts"
import type { Area } from "../state/plan.ts"
import { typstText } from "../state/typst-text.ts"
import type {
  FromWorker,
  Results,
  Task,
  TaskType,
  ToWorker,
} from "./typst-messages.ts"

const send = (message: FromWorker, transfer: Transferable[] = []) =>
  self.postMessage(message, { transfer })

const renderer = init({ module_or_path: wasmUrl }).then(() =>
  new TypstRendererBuilder().build()
)
let session: RenderSession | undefined
let sizes: { width: number; height: number }[] = []

/** The parts of a drawing, as bits of `data_selection`. */
const [nothing, body, semantics] = [0, 1 << 0, 1 << 3]

async function render(
  page: number,
  parts: number,
  context: OffscreenCanvasRenderingContext2D | null = null,
  scale = 1,
  area?: Area
) {
  const options = new RenderPageImageOptions()
  options.page_off = page
  options.data_selection = parts
  options.pixel_per_pt = scale
  options.background_color = "#ffffff"
  if (area) {
    options.window_lo_x = area.x
    options.window_lo_y = area.y
    options.window_hi_x = area.x + area.width
    options.window_hi_y = area.y + area.height
  }
  const result = (await (
    await renderer
  ).render_page_to_canvas(session!, context, options)) as {
    cacheKey: string
    htmlSemantics?: string[]
  }
  return { key: result.cacheKey, html: result.htmlSemantics?.[0] ?? "" }
}

interface Answer<T extends TaskType> {
  result: Results[T]
  transfer?: Transferable[]
}

const handlers: { [T in TaskType]: (task: Task<T>) => Promise<Answer<T>> } = {
  async merge({ full, data, reader }) {
    const old = reader < sizes.length ? await render(reader, semantics) : null
    if (full) {
      session?.free()
      session = (await renderer).create_session()
    }
    ;(await renderer).manipulate_data(session!, "merge", data)
    const before = sizes.length
    sizes = pageSizes()
    if (!old) return { result: { sizes, moved: 0 } }

    const parts = [textParts(old.html)]
    const found = await findPage(
      reader,
      sizes.length,
      sizes.length - before,
      async (page) => {
        const { key, html } = await render(page, semantics)
        return key === old.key ? 1 : similarity(parts, [textParts(html)])
      }
    )
    return { result: { sizes, moved: (found ?? reader) - reader } }
  },

  async draw({ page, scale, area, whole, known, broken }) {
    // The message before this one can have removed the page.
    if (page >= sizes.length) return { result: { state: "gone" } }
    const { key: look } = await render(page, nothing)
    if (look === known) return { result: { look, state: "same" } }
    if (broken.includes(look)) return { result: { look, state: "broken" } }
    send({ type: "drawing", look })

    const canvas = new OffscreenCanvas(area.pixelWidth, area.pixelHeight)
    const context = canvas.getContext("2d")!
    if (!whole) moveOrigin(context, -area.x * scale, -area.y * scale)
    const { html } = await render(
      page,
      whole ? body | semantics : body,
      context,
      scale,
      whole ? undefined : area
    )
    const bitmap = canvas.transferToImageBitmap()
    return {
      result: { look, state: "drawn", bitmap, links: typstLinks(html) },
      transfer: [bitmap],
    }
  },

  async texts() {
    if (!session) return { result: [] }
    const svg = (await renderer).svg_data(session, body | semantics)
    return { result: typstText(svg) }
  },
}

/**
 * The renderer always puts the page's corner at 0, 0. This moves it, by adding
 * to every transformation that the renderer sets.
 */
function moveOrigin(
  context: OffscreenCanvasRenderingContext2D,
  x: number,
  y: number
) {
  const set = context.setTransform.bind(context) as (...m: number[]) => void
  Object.assign(context, {
    setTransform: (
      a: number,
      b: number,
      c: number,
      d: number,
      e: number,
      f: number
    ) => set(a, b, c, d, e + x, f + y),
  })
}

function pageSizes(): { width: number; height: number }[] {
  if (!session) return []
  const pages = session.pages_info
  const sizes = Array.from({ length: pages.page_count }, (_, i) => {
    const page = pages.page(i)
    const size = { width: page.width_pt, height: page.height_pt }
    page.free()
    return size
  })
  pages.free()
  return sizes
}

let queue = Promise.resolve()
self.onmessage = ({ data }: MessageEvent<ToWorker>) => {
  if (data.type === "image") return images.get(data.id)?.(data.bitmap)
  const { id } = data
  queue = queue.then(async () => {
    try {
      const { result, transfer } =
        data.type === "merge"
          ? await handlers.merge(data)
          : data.type === "texts"
            ? await handlers.texts(data)
            : await handlers.draw(data)
      send({ type: "result", id, result }, transfer)
    } catch (error) {
      send({ type: "error", id, error: String(error) })
    }
  })
}

/*
 * The renderer panics if it cannot decode an image, so both ways of decoding
 * give an empty one instead.
 */
const images = new Map<number, (bitmap: ImageBitmap | null) => void>()
let imageCount = 0
const emptyImage = () => new OffscreenCanvas(1, 1).transferToImageBitmap()

const decode = self.createImageBitmap.bind(self)
Object.assign(self, {
  createImageBitmap: (image: Blob) => decode(image).catch(emptyImage),
  /** The renderer calls this. Only the page can draw an SVG. */
  loadSvg: async (svg: Uint8Array) => {
    const id = ++imageCount
    const drawn = await new Promise<ImageBitmap | null>((resolve) => {
      images.set(id, resolve)
      send({ type: "image", id, svg })
    })
    images.delete(id)
    return drawn ?? emptyImage()
  },
})
