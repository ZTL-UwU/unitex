import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join, relative, resolve, sep } from "node:path"
import type { Plugin } from "vite"

const FILE = "third-party-notices.txt"
const packages = resolve(import.meta.dirname, "../packages")

/** What isn't an npm package, or doesn't carry its licence in one. */
const writtenLists = [
  join(import.meta.dirname, "./licenses/typst-crates.txt"),
  join(import.meta.dirname, "./licenses/tex-fmt-crates.txt"),
  join(packages, "compiler-api/src/display-list/LICENSE-realtime-tex.txt"),
  join(packages, "compiler-typst/fonts/LICENSES.txt"),
  join(packages, "editor/THIRD_PARTY_NOTICES.txt"),
  join(packages, "preview/fonts/LICENSES.txt"),
]
/** Of the optional engine. It has the link to its source, which the AGPL asks for. */
const texyonList = join(packages, "compiler-texyon/THIRD_PARTY_NOTICES.txt")
/** The same for the engines with LuaTeX, whose texts are in their packages. */
const luaEngines = [
  {
    engine: "rtex-engine",
    title: "LuaHBTeX and realtime-tex source",
    list: join(packages, "compiler-rtex/THIRD_PARTY_NOTICES.txt"),
  },
  {
    engine: "tex-engine",
    title: "Source of the LuaHBTeX in unitex's own engine",
    list: join(packages, "compiler-tex/THIRD_PARTY_NOTICES.txt"),
  },
]
/** What the server passes on to them, from tooling/texlive/licences.mjs. */
const texliveList = join(import.meta.dirname, "./licenses/texlive.txt")

/**
 * Typst's crates are in `typst-crates.txt`, and the few grammars that the editor
 * uses, of the hundreds in the package, in the editor's list.
 */
const listedElsewhere =
  /^(?:@myriaddreamin\/typst-ts-.*|tinymist-web|tm-grammars)$/

/** Used by the style sheet, whose imports Tailwind resolves by itself. */
const inStyles = [
  "tailwindcss",
  "tw-animate-css",
  "shadcn",
  "@fontsource-variable/geist",
  "@fontsource-variable/geist-mono",
].map((name) => join(packages, "ui/node_modules", name))

/** Its own licence. That of Chromium is a file beside the program. */
const electronPackage = resolve(
  packages,
  "../apps/desktop/node_modules/electron"
)

/** The folder of the npm package that a module belongs to. */
export function packageFolder(module: string): string | null {
  return (
    /^\0?(.*\/node_modules\/(?:@[^/]+\/)?[^/@?]+)\//.exec(
      module.split(sep).join("/")
    )?.[1] ?? null
  )
}

function licenceFiles(folder: string): string[] {
  return (
    readdirSync(folder, { withFileTypes: true, recursive: true })
      .filter((entry) => entry.isFile())
      .filter(({ name }) =>
        /^(?:licen[cs]e|copying|notice|third-?party-?notices)/i.test(name)
      )
      .filter(({ name }) => !/\.(?:[cm]?[jt]sx?|json|map)$/i.test(name))
      // Of fonts in PDF.js that we replace: see packages/preview/fonts.
      .filter(({ name }) => name !== "LICENSE_LIBERATION")
      .map(({ parentPath, name }) => join(parentPath, name))
      .filter((path) => !relative(folder, path).includes("node_modules"))
      .sort()
  )
}

export function textOf(file: string): string {
  const text = readFileSync(file, "utf8").replace(/\r\n?/g, "\n")
  return (file.endsWith(".html") ? withoutTags(text) : text).trim()
}

/** The list of Rust's standard library is a page. */
const withoutTags = (html: string): string =>
  html
    .replace(/<(style|title)\b[^]*?<\/\1>|<[^>]*>/g, "")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(+code))
    .replace(/(?:[ \t]*\n){3,}/g, "\n\n")

/**
 * Keep directions before the thousands of lines of licence texts. Takes the lists
 * of the engines in the build, those with LuaTeX by the name of their package.
 */
export function sourceOffers(
  lists: Readonly<Record<string, string>>,
  texyon?: string
) {
  const offers = []
  for (const { engine, title } of luaEngines) {
    const list = lists[engine]
    if (!list) continue
    const link = new RegExp(
      `^https://github\\.com/ZTL-UwU/unitex/releases/tag/${engine}-\\S+\\nas \\S+-source\\.tar$`,
      "m"
    ).exec(textOf(list))
    if (!link) throw new Error(`Missing source offer of ${engine}`)
    offers.push(title + "\n" + link[0])
  }
  if (texyon) {
    const link =
      /^https:\/\/github\.com\/texyon-org\/texyon\/tree\/[a-f0-9]{40}$/m.exec(
        textOf(texyon)
      )
    if (!link) throw new Error("Missing Texyon source offer")
    offers.push("Texyon source\n" + link[0])
  }
  return offers.join("\n\n")
}

/** The licence texts of the packages in these folders, as one text. */
export function noticesOf(
  folders: Iterable<string>,
  { hasTexyon }: { hasTexyon: boolean }
): string {
  const sections = new Map<string, string>()
  const without: string[] = []
  const engines = new Set<string>()
  for (const folder of folders) {
    const { name, version, homepage } = JSON.parse(
      readFileSync(join(folder, "package.json"), "utf8")
    ) as { name: string; version: string; homepage?: string }
    if (listedElsewhere.test(name)) continue
    engines.add(name.replace("@unitex/", ""))
    const files = licenceFiles(folder)
    if (files.length === 0) without.push(`${name} ${version}`)
    const title = `${name} ${version}${homepage ? ` (${homepage})` : ""}`
    const texts = files.map(textOf)
    sections.set(title, [title, ...texts].join("\n\n"))
  }
  if (without.length > 0) {
    throw new Error(
      `The app contains packages without a licence text: ${without.join(", ")}. ` +
        "Add the text to the lists in tooling/notices.ts."
    )
  }
  const lua = luaEngines.filter(({ engine }) => engines.has(engine))
  const line = `\n\n${"=".repeat(80)}\n\n`
  return [
    ...[
      sourceOffers(
        Object.fromEntries(lua.map(({ engine, list }) => [engine, list])),
        hasTexyon ? texyonList : undefined
      ),
    ].filter(Boolean),
    "unitex contains the following software and fonts.",
    ...[...sections].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, s]) => s),
    ...writtenLists.map(textOf),
    ...(hasTexyon ? [texyonList] : []).map(textOf),
    ...(hasTexyon || lua.length > 0
      ? [join(packages, "bibtex/THIRD_PARTY_NOTICES.txt")]
      : []
    ).map(textOf),
    ...lua.map(({ list }) => textOf(list)),
    ...(lua.length > 0 ? [texliveList] : []).map(textOf),
  ]
    .join(line)
    .replace(/\r\n?/g, "\n")
    .concat("\n")
}

/**
 * Writes the licences of everything the build contains into one file for the
 * About dialog. Workers are builds of their own, so they need `inWorkers`.
 */
export function notices(options: {
  hasTexyon: boolean
  /** The page runs in the desktop app. */
  hasElectron?: boolean
}): {
  inApp: Plugin
  inWorkers: () => Plugin
} {
  const folders = new Set<string>()
  const collect = (modules: Iterable<string>) => {
    for (const module of modules) {
      const folder = packageFolder(module)
      if (folder && existsSync(join(folder, "package.json"))) {
        folders.add(folder)
      }
    }
  }
  return {
    inWorkers: () => ({
      name: "unitex:notices-in-workers",
      generateBundle() {
        collect(this.getModuleIds())
      },
    }),
    inApp: {
      name: "unitex:notices",
      configureServer({ middlewares }) {
        middlewares.use(`/${FILE}`, (_, response) => {
          response.setHeader("content-type", "text/plain; charset=utf-8")
          response.end("The list is written when the app is built.\n")
        })
      },
      generateBundle: {
        order: "post",
        handler() {
          collect(this.getModuleIds())
          this.emitFile({
            type: "asset",
            fileName: FILE,
            source: noticesOf(
              [
                ...folders,
                ...inStyles,
                ...(options.hasElectron ? [electronPackage] : []),
              ],
              options
            ),
          })
        },
      },
    },
  }
}
