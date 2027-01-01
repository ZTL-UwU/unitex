import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import type { Plugin } from "vite"

const path = join(import.meta.dirname, "service-worker.js")
const source = readFileSync(path, "utf8")

/**
 * Of the build, what is loaded before anyone needs it: scripts, styles, and the
 * fonts of the app and of the editor's icons. Engines are kept once they were
 * used.
 */
const isFirst = (path: string) =>
  /\.(?:js|css|woff2)$|\/codicon-[^/]*\.ttf$/.test(path)

/** The modules of each engine that the app does not have from the start. */
const partOf: Record<string, RegExp> = {
  rtex: /\/(?:compiler-rtex\/src\/(?!storage\.ts|policy\.ts)|@unitex\/rtex-engine\/)/,
  tex: /\/(?:compiler-tex\/src\/(?!storage\.ts|policy\.ts)|@unitex\/tex-engine\/)/,
  texyon: /\/(?:compiler-texyon\/|@texyon\/wasm\/)/,
}

/** What they have in common, which Vite puts into files of its own. */
const shared = /\/packages\/bibtex\//

/** Writes the service worker, which knows all files of the build. */
export function offline(workerSources: (name: string) => string[]): Plugin {
  return {
    name: "unitex:offline",
    apply: "build",
    enforce: "post",
    generateBundle: {
      order: "post",
      handler(_, bundle) {
        // Such as a test that builds one module.
        const page = bundle["index.html"]
        if (page?.type !== "asset") return
        const all = Object.keys(bundle)
          .filter((name) => name.startsWith("assets/"))
          .map((name) => `/${name}`)
          .sort()
        // Drivers can all have names like src-<hash>.js. Workers are
        // assets here, and Texyon also emits a script from its npm package.
        const engines = Object.fromEntries(
          Object.keys(partOf).map((name): [string, string[]] => [name, []])
        )
        const first = all.filter((path) => {
          const file = bundle[path.slice(1)]!
          const ids =
            file.type === "chunk"
              ? Object.keys(file.modules)
              : [...workerSources(path.slice(1)), ...file.originalFileNames]
          const names = Object.keys(engines)
          const owner = names.find((name) =>
            ids.some((id) => partOf[name]!.test(id))
          )
          const isShared = ids.some((id) => shared.test(id))
          const users = owner ? [owner] : isShared ? names : []
          for (const name of users) engines[name]!.push(path)
          return users.length === 0 && isFirst(path)
        })
        const list = (paths: string[]) =>
          paths.map((path) => JSON.stringify(path)).join(",")
        // The page or the worker can change while all other files stay the same.
        const version = createHash("sha256")
          .update(source)
          .update(all.join())
          .update(first.join())
          .update(JSON.stringify(engines))
          .update(page.source)
          .digest("hex")
        this.emitFile({
          type: "asset",
          fileName: "sw.js",
          originalFileName: path,
          source: source
            .replace("__VERSION__", version.slice(0, 12))
            .replace('"__FIRST__"', () => list(first))
            .replace('"__ENGINES__"', () => JSON.stringify(engines))
            .replace('"__ALL__"', () => list(all)),
        })
      },
    },
  }
}
