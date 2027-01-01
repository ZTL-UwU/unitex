import { createHash } from "node:crypto"
import { writeFileSync } from "node:fs"
import { relative, resolve, sep } from "node:path"
import type { Plugin } from "vite"

export interface Output {
  sources: string[]
  imports: string[]
  dynamicImports?: string[]
  sha256?: string
  entry: boolean
}

// Workers have their own Rolldown builds. Vite emits their chunks again as
// assets of the outer build, without module IDs. Keep the original records.
export function licenceManifest() {
  const files = new Map<string, Output>()
  function collect(worker: boolean): Plugin {
    let root: string
    return {
      name: "unitex:licence-manifest",
      apply: "build",
      enforce: "post",
      configResolved(config) {
        root = config.root
      },
      generateBundle: {
        order: "post",
        handler(_, bundle) {
          for (const file of Object.values(bundle)) {
            const chunk = file.type === "chunk"
            if (!chunk && files.has(file.fileName)) continue
            const ids = chunk
              ? Object.keys(file.modules)
              : file.originalFileNames
            // One that only passes on what another has contains no module.
            if (chunk && ids.length === 0 && file.facadeModuleId)
              ids.push(file.facadeModuleId)
            if (!chunk && file.fileName.endsWith(".css"))
              ids.push(
                ...[...this.getModuleIds()].filter((id) => id.endsWith(".css"))
              )
            const sources = ids
              .map((id) => id.replace(/^\0/, "").split("?")[0]!)
              .filter(
                (id) =>
                  id && !id.startsWith("virtual:") && !id.startsWith("vite:")
              )
              .map((id) =>
                relative(root, resolve(root, id)).split(sep).join("/")
              )
            files.set(file.fileName, {
              sources,
              imports: chunk
                ? [
                    ...file.imports,
                    ...(file.viteMetadata?.importedAssets ?? []),
                    ...(file.viteMetadata?.importedCss ?? []),
                  ]
                : [],
              ...(chunk
                ? {
                    dynamicImports: file.dynamicImports,
                    sha256: createHash("sha256")
                      .update(file.code)
                      .digest("hex"),
                  }
                : {}),
              entry: chunk && file.isEntry && !worker,
            })
          }
        },
      },
      writeBundle(options) {
        if (!worker)
          writeFileSync(
            resolve(root, options.dir!) + ".licences.json",
            JSON.stringify(Object.fromEntries(files))
          )
      },
    }
  }
  return {
    app: collect(false),
    worker: () => collect(true),
    workerSources: (name: string) => files.get(name)?.sources ?? [],
  }
}
