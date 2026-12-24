import init, {
  RenderPageImageOptions,
  TypstRendererBuilder,
  type RenderSession,
  type TypstRenderer,
} from "@myriaddreamin/typst-ts-renderer"
import wasmUrl from "@myriaddreamin/typst-ts-renderer/wasm?url"
import type { Preview } from "@unitex/compiler-api"

let renderer: Promise<TypstRenderer> | null = null

async function start() {
  await init({ module_or_path: wasmUrl })
  return new TypstRendererBuilder().build()
}

/** Applies previews in order, as the real viewer does, and draws pages. */
export class Viewer {
  readonly #renderer: TypstRenderer
  #session: RenderSession | null = null

  private constructor(renderer: TypstRenderer) {
    this.#renderer = renderer
  }

  static async open() {
    return new Viewer(await (renderer ??= start()))
  }

  show(preview: Preview) {
    if (preview.kind !== "typst-vector") throw new Error("Not a Typst preview")
    if (preview.full) {
      this.#session?.free()
      this.#session = this.#renderer.create_session()
    }
    if (!this.#session) throw new Error("The first preview is not full")
    this.#renderer.manipulate_data(this.#session, "merge", preview.data)
  }

  get pageCount() {
    return this.#session?.pages_info.page_count ?? 0
  }

  /** The pixels of every page, as one hash each, and how many are dark. */
  async draw(): Promise<{ hash: string; ink: number }[]> {
    const pages = []
    for (let page = 0; page < this.pageCount; page++) {
      const { width_pt, height_pt } = this.#session!.pages_info.page(page)
      const canvas = new OffscreenCanvas(
        Math.ceil(width_pt),
        Math.ceil(height_pt)
      )
      const context = canvas.getContext("2d", { willReadFrequently: true })!
      const options = new RenderPageImageOptions()
      options.background_color = "#ffffff"
      options.page_off = page
      options.pixel_per_pt = 1
      await this.#renderer.render_page_to_canvas(
        this.#session!,
        context,
        options
      )
      const { data } = context.getImageData(0, 0, canvas.width, canvas.height)
      const digest = await crypto.subtle.digest("SHA-256", data)
      const hash = Array.from(new Uint8Array(digest).slice(0, 8), (byte) =>
        byte.toString(16).padStart(2, "0")
      ).join("")
      let ink = 0
      for (let i = 0; i < data.length; i += 4) if (data[i]! < 128) ink++
      pages.push({ hash, ink })
    }
    return pages
  }
}
