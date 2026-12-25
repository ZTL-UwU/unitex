import { readdirSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { extname, join, relative, sep } from "node:path"

import { isTypstWorker, typstWorkerPolicy } from "@unitex/compiler-typst/policy"
import {
  isTinymistWorker,
  tinymistWorkerPolicy,
} from "@unitex/language-typst/policy"
import { pagePolicy } from "@unitex/workspace/policy"

import { host } from "./address.ts"

const types: Record<string, string> = {
  ".bcmap": "application/octet-stream",
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".otf": "font/otf",
  ".pfb": "application/octet-stream",
  ".svg": "image/svg+xml",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
  ".woff2": "font/woff2",
}

const policyOf = (path: string) =>
  isTypstWorker(path)
    ? typstWorkerPolicy
    : isTinymistWorker(path)
      ? tinymistWorkerPolicy
      : pagePolicy

/**
 * Serves the page's files from `folder`. It knows them all from the start and
 * looks requests up in that list, so no address leads anywhere else.
 *
 * Nothing in the app asks for a part of a file, so ranges are not supported.
 */
export function serveBundle(
  folder: string
): (request: Request) => Promise<Response> {
  const files = new Map<string, string>()
  for (const entry of readdirSync(folder, {
    withFileTypes: true,
    recursive: true,
  })) {
    if (!entry.isFile()) continue
    const file = join(entry.parentPath, entry.name)
    files.set(`/${relative(folder, file).split(sep).join("/")}`, file)
  }

  return async ({ url, method }) => {
    const { hostname, pathname } = new URL(url)
    // Addresses inside the app, such as `/projects/…`, get its page. A file
    // that is missing has to fail, not to arrive as a page.
    const path = extname(pathname) === "" ? "/index.html" : pathname
    const file = files.get(path)
    if (hostname !== host || method !== "GET" || !file) {
      return new Response("Not found", { status: 404 })
    }
    return new Response(await readFile(file), {
      headers: {
        "content-type": types[extname(path)] ?? "application/octet-stream",
        "content-security-policy": policyOf(path),
        "cross-origin-opener-policy": "same-origin",
        "x-content-type-options": "nosniff",
      },
    })
  }
}
