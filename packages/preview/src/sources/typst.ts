import type { PageLocation, Preview } from "@unitex/compiler-api"

import type { PageLink } from "../state/links.ts"
import type { PageText } from "../state/page-text.ts"
import {
  canvasOf,
  type Drawing,
  type DrawRequest,
  NeedFull,
  type Reader,
  type Source,
  type SourcePage,
} from "./source.ts"
import { loadSvg } from "./svg.ts"
import type {
  FromWorker,
  Results,
  Task,
  TaskType,
  ToWorker,
} from "./typst-messages.ts"
import RenderWorker from "./typst-renderer.ts?worker"

/** After this, the renderer counts as stuck. */
const patience = 15_000

/** Typst's own vector format, drawn by typst.ts in a worker. */
export class TypstSource implements Source {
  readonly kind = "typst-vector"
  readonly complete = true
  readonly incomplete = false
  readonly drawsParts = true
  readonly hasText = false
  readonly parallel = 1
  pages: readonly SourcePage[] = []

  private worker: Worker | null = null
  private readonly waiting = new Map<
    number,
    { resolve: (result: never) => void; reject: (error: Error) => void }
  >()
  private taskCount = 0
  private timer: ReturnType<typeof setTimeout> | undefined
  private merges = 0
  private isMerging = false
  /** What the worker draws now. */
  private look: string | null = null
  /** Drawing one of these again would break the next renderer too. */
  private readonly broken = new Set<string>()

  async apply(preview: Preview, reader: Reader): Promise<{ moved: number }> {
    if (preview.kind !== this.kind) throw new Error("Another kind of preview")
    const { full, data } = preview
    if (!this.worker) {
      if (!full) throw new NeedFull("The renderer is new")
      this.start()
    }
    const merge = ++this.merges
    this.isMerging = true
    const { sizes, moved } = await this.run(
      "merge",
      { full, data, reader: reader.page },
      // A part of a larger buffer cannot be transferred alone.
      data.byteLength === data.buffer.byteLength ? [data.buffer] : []
    ).finally(() => (this.isMerging = false))
    // Any page may have changed. The renderer finds out when it draws.
    this.pages = sizes.map((size) => ({ key: String(merge), size }))
    return { moved }
  }

  async draw(request: DrawRequest): Promise<Drawing | "same" | null> {
    const { page, scale, area, pixelWidth, pixelHeight, shown } = request
    // Page numbers may mean other pages by the time the worker reads this.
    if (this.isMerging) return null
    const { size } = this.pages[page]!
    const key = this.pages[page]!.key!
    const result = await this.run("draw", {
      page,
      scale,
      area: area ?? { x: 0, y: 0, ...size!, pixelWidth, pixelHeight },
      whole: !area,
      known: shown?.scale === scale ? shown.look : undefined,
      broken: [...this.broken],
    })
    if (result.state === "gone") return null
    if (result.state === "same") return "same"
    if (result.state === "broken") throw new Error("This page cannot be drawn")
    return {
      element: canvasOf(result.bitmap),
      key,
      size: size!,
      scale,
      look: result.look,
      overlay: area ? undefined : Promise.resolve({ links: result.links }),
    }
  }

  async find(to: Exclude<PageLink["to"], { url: string }>) {
    return "location" in to ? (to.location satisfies PageLocation) : null
  }

  texts(): Promise<PageText[]> {
    return this.run("texts", {})
  }

  dispose(): void {
    this.stop(new Error("The viewer is closed"))
  }

  private start(): void {
    this.worker = new RenderWorker()
    this.worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
      if (data.type === "drawing") this.look = data.look
      else if (data.type === "image") void this.drawImage(data.id, data.svg)
      else if (data.type === "error") this.fail(data.error)
      else {
        this.look = null
        const task = this.waiting.get(data.id)
        this.waiting.delete(data.id)
        this.watch()
        task?.resolve(data.result as never)
      }
    }
    this.worker.onerror = (event) => {
      event.preventDefault()
      this.fail(event.message)
    }
  }

  /** Whatever went wrong, the renderer may have lost a merge. */
  private fail(reason: string): void {
    if (this.look) this.broken.add(this.look)
    this.stop(new NeedFull(`The Typst renderer failed: ${reason}`))
  }

  private stop(error: Error): void {
    clearTimeout(this.timer)
    this.worker?.terminate()
    this.worker = null
    this.look = null
    const waiting = [...this.waiting.values()]
    this.waiting.clear()
    for (const { reject } of waiting) reject(error)
  }

  private run<T extends TaskType>(
    type: T,
    task: Task<T>,
    transfer: Transferable[] = []
  ): Promise<Results[T]> {
    const { worker } = this
    if (!worker) return Promise.reject(new NeedFull("The renderer is gone"))
    const id = ++this.taskCount
    worker.postMessage({ type, id, ...task } as unknown as ToWorker, transfer)
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject })
      if (this.waiting.size === 1) this.watch()
    })
  }

  /** Gives the next answer its time. */
  private watch(): void {
    clearTimeout(this.timer)
    if (this.waiting.size === 0) return
    this.timer = setTimeout(() => this.fail("no answer"), patience)
  }

  /** The worker cannot draw an SVG: that takes an `<img>`, which is safe too. */
  private async drawImage(id: number, svg: Uint8Array): Promise<void> {
    const { worker } = this
    const bitmap = await rasterize(svg).catch(() => null)
    const answer: ToWorker = { type: "image", id, bitmap }
    worker?.postMessage(answer, bitmap ? [bitmap] : [])
  }
}

/** Sharp enough for a figure of normal size, and at most 16 MB. */
const maxImageSide = 2048

async function rasterize(svg: Uint8Array): Promise<ImageBitmap> {
  const image = await loadSvg(new TextDecoder().decode(svg))
  const { naturalWidth: width, naturalHeight: height } = image
  const scale = Math.min(4, maxImageSide / Math.max(width, height))
  const canvas = new OffscreenCanvas(
    Math.max(1, Math.round(width * scale)),
    Math.max(1, Math.round(height * scale))
  )
  canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height)
  return canvas.transferToImageBitmap()
}
