import { createHash, randomUUID } from "node:crypto"
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import type { ServerResponse } from "node:http"
import { homedir } from "node:os"
import { join } from "node:path"

import type { Connect, Plugin } from "vite"

const maxBytes = 32 * 2 ** 20
const timeoutMs = 60_000

/** Noto Sans CJK, at the state of this commit. */
const cjkFont = {
  name: "NotoSansCJKsc-Regular.otf",
  folder:
    "https://raw.githubusercontent.com/notofonts/noto-cjk/f8d157532fbfaeda587e826d4cd5b21a49186f7c/Sans/OTF/SimplifiedChinese",
  sha256: "2c76254f6fc379fddfce0a7e84fb5385bb135d3e399294f6eeb6680d0365b74b",
}

/** The same names that the Typst driver asks for. */
const archive = /^[a-z0-9]+(?:-[a-z0-9]+)*-\d{1,6}\.\d{1,6}\.\d{1,6}\.tar\.gz$/

/** TeX Live for Texyon: one file of 1.9 GB, read in small parts. */
const texlive = "texlive2026.ttb"

interface Wanted {
  /** Where it is kept, in the cache's folder. */
  key: string
  url: string
  sha256?: string
  range?: { first: number; last: number }
}

/**
 * FOR DEVELOPMENT ONLY. The page may load nothing from another origin, so this
 * passes on what its engines ask for, from fixed addresses:
 *
 * - `/typst-packages/`: Typst's packages
 * - `/typst-fonts/`: a font for Chinese, Japanese and Korean
 * - `/texlive-packages/`: the packages of TeX Live for Texyon
 *
 * TeX Live's files for LuaLaTeX, `/api/v1/texlive/`, come from the folder in
 * UNITEX_TEXLIVE_FOLDER, as on the server. See docs/SELF_HOSTING.md.
 *
 * It is part of Vite's servers and not of the app: nothing of it is in a build.
 * B4 builds the proxy that users get.
 */
export function engineFiles(): Plugin {
  /** Tests have servers and a folder of their own. */
  const {
    UNITEX_TYPST_REGISTRY,
    UNITEX_TEXYON_PACKAGES,
    UNITEX_ENGINE_CACHE,
    UNITEX_TEXLIVE_FOLDER,
    XDG_CACHE_HOME,
  } = process.env
  const registry = UNITEX_TYPST_REGISTRY ?? "https://packages.typst.org/preview"
  const fonts = UNITEX_TYPST_REGISTRY ?? cjkFont.folder
  const texyon = UNITEX_TEXYON_PACKAGES ?? "https://bundles.texyon.org"
  const cacheDir =
    UNITEX_ENGINE_CACHE ??
    join(XDG_CACHE_HOME || join(homedir(), ".cache"), "unitex")
  /** Two requests for one file make one download. */
  const running = new Map<string, Promise<Buffer | null>>()

  /** Null for what is not served here. */
  function wantedBy(path: string, range: string | undefined): Wanted | null {
    const [, folder, name = "", ...rest] = path.split("/")
    if (rest.length > 0) return null
    if (folder === "typst-packages" && archive.test(name)) {
      return { key: `typst/${name}`, url: `${registry}/${name}` }
    }
    if (folder === "typst-fonts" && name === cjkFont.name) {
      const { sha256 } = cjkFont
      return { key: `typst/${name}`, url: `${fonts}/${name}`, sha256 }
    }
    if (folder === "texlive-packages" && name === texlive) {
      const [, from, to] =
        /^bytes=(\d{1,12})-(\d{1,12})$/.exec(range ?? "") ?? []
      const [first, last] = [Number(from), Number(to)]
      if (!(first <= last && last - first < maxBytes)) return null
      return {
        key: `texyon/${name}-${first}-${last}`,
        url: `${texyon}/${name}`,
        range: { first, last },
      }
    }
    return null
  }

  /** Null if the server does not have it. */
  function get(wanted: Wanted): Promise<Buffer | null> {
    const { key } = wanted
    const known = running.get(key)
    if (known) return known
    const work = load(wanted).finally(() => running.delete(key))
    running.set(key, work)
    return work
  }

  async function load({
    key,
    url,
    sha256,
    range,
  }: Wanted): Promise<Buffer | null> {
    const file = join(cacheDir, key)
    const cached = await readFile(file).catch(() => null)
    if (cached) return cached

    const response = await fetch(url, {
      headers: range ? { range: `bytes=${range.first}-${range.last}` } : {},
      // It could lead anywhere, such as into this computer's own network.
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (response.status === 404) return null
    if (response.status !== (range ? 206 : 200)) {
      throw new Error(`The answer was ${response.status}`)
    }
    const content = await readAtMost(response, maxBytes)
    if (range && content.length !== range.last - range.first + 1) {
      throw new Error("It is not the part that was asked for")
    }
    if (sha256) {
      const actual = createHash("sha256").update(content).digest("hex")
      if (actual !== sha256) throw new Error("It is not the expected file")
    }
    const part = `${file}.${randomUUID()}`
    try {
      await mkdir(join(file, ".."), { recursive: true })
      await writeFile(part, content)
      await rename(part, file)
    } catch (error) {
      // It works without, only slower the next time.
      console.warn(`Could not keep ${key}:`, error)
      await rm(part, { force: true })
    }
    return content
  }

  const sendTexlive = async (name: string, response: ServerResponse) => {
    const isName = /^[0-9a-f]{64}$/.test(name)
    const content =
      UNITEX_TEXLIVE_FOLDER && isName
        ? await readFile(join(UNITEX_TEXLIVE_FOLDER, name)).catch(() => null)
        : null
    response.statusCode = content ? 200 : 404
    response.setHeader("content-type", "application/octet-stream")
    if (content) {
      response.setHeader("cache-control", "max-age=31536000, immutable")
    }
    response.end(content)
  }

  const handle: Connect.NextHandleFunction = (request, response, next) => {
    const { pathname } = new URL(request.url ?? "/", "http://localhost")
    const [, texlive] = /^\/api\/v1\/texlive\/(.*)$/.exec(pathname) ?? []
    if (texlive !== undefined) return void sendTexlive(texlive, response)
    if (
      !/^\/(?:typst-packages|typst-fonts|texlive-packages)\//.test(pathname)
    ) {
      return next()
    }
    const answer = (status: number, text: string) => {
      response.statusCode = status
      response.setHeader("content-type", "text/plain")
      response.end(text)
    }
    const wanted = wantedBy(pathname, request.headers.range)
    if (request.method !== "GET" || !wanted) return answer(404, "Not found")
    get(wanted).then(
      (content) => {
        if (!content) return answer(404, "Not found")
        response.setHeader("content-type", "application/octet-stream")
        response.setHeader("cache-control", "max-age=31536000, immutable")
        if (wanted.range) {
          const { first, last } = wanted.range
          response.statusCode = 206
          response.setHeader("content-range", `bytes ${first}-${last}/*`)
          response.setHeader("content-length", content.length)
        }
        response.end(content)
      },
      (error: unknown) => {
        console.warn(`Could not get ${wanted.url}:`, error)
        answer(502, "Not available")
      }
    )
  }

  return {
    name: "unitex:engine-files",
    configureServer: ({ middlewares }) => void middlewares.use(handle),
    configurePreviewServer: ({ middlewares }) => void middlewares.use(handle),
  }
}

async function readAtMost(response: Response, max: number): Promise<Buffer> {
  const chunks: Uint8Array[] = []
  let length = 0
  for await (const chunk of response.body ?? []) {
    length += chunk.length
    // Leaving the loop stops the download.
    if (length > max) throw new Error(`It has more than ${max} bytes`)
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}
