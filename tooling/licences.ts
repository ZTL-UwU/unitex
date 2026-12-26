import {
  existsSync,
  globSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs"
import { basename, join, relative, resolve, sep } from "node:path"
import type { Output } from "./licence-manifest.ts"
import { packages } from "./licence-packages.ts"

// Bare "gpl" also occurs as a language extension in Typst and as three
// coincidental bytes in NewCM. Look for licence wording or a version in code.
const marker =
  /\b[al]gpl\b|\b[al]?gpl(?:[- ]?v?\d|[- ](?:only|licensed|licen[cs]e))|(?:licen[cs]e(?:-identifier)?|GNU)[: ]+\s*[al]?gpl\b|GNU\s+(?:(?:Affero|Lesser|Library)\s+)?General\s+Public\s+Licen[cs]e|gnu\.org\/licenses\/(?:old-licenses\/)?[al]?gpl/i

const notices = [
  "compiler-typst/fonts/LICENSES.txt",
  "compiler-api/src/display-list/LICENSE-realtime-tex.txt",
  "compiler-rtex/THIRD_PARTY_NOTICES.txt",
  "compiler-texyon/THIRD_PARTY_NOTICES.txt",
  "compiler-rtex/test/texlive/LICENSES.txt",
  "editor/THIRD_PARTY_NOTICES.txt",
  "preview/fonts/LICENSES.txt",
  "preview/samples/drawn/LICENSES.txt",
]

export function checkNotices(root: string) {
  for (const name of notices) {
    const path = join(root, "packages", name)
    if (!existsSync(path) || !readFileSync(path, "utf8").trim())
      throw new Error(`${name}: restore third-party notices.`)
  }
}

function startup(files: Record<string, Output>, dir: string) {
  const loaded = new Set<string>()
  function add(name: string) {
    if (loaded.has(name)) return
    loaded.add(name)
    for (const child of files[name]?.imports ?? []) add(child)
  }
  for (const [name, file] of Object.entries(files)) if (file.entry) add(name)
  const html = join(dir, "index.html")
  if (existsSync(html)) {
    for (const link of readFileSync(html, "utf8").matchAll(
      /<(?:script|link)\b[^>]*?\b(?:src|href)=["'](?:\.\/|\/)?([^"'?#]+)/gi
    ))
      add(link[1]!)
  }
  return loaded
}

// Check copied files too, even if someone renames them or puts them in public/.
function copies(
  root: string,
  { engine, wasm, rtexEngine }: ReturnType<typeof packages>
) {
  const bySize = new Map<number, string[]>()
  for (const [cwd, names] of [
    [
      engine,
      [
        "assets/**/*",
        "test/packages.ttb",
        "src/**/*",
        "THIRD_PARTY_NOTICES.txt",
      ],
    ],
    [wasm, ["dist/*", "src/**/*"]],
    [rtexEngine, ["*", "tex/**/*"]],
  ] as const) {
    if (!cwd || !existsSync(cwd)) continue
    for (const name of globSync(names, { cwd })) {
      const path = join(cwd, name)
      const stat = statSync(path)
      if (stat.isFile())
        bySize.set(stat.size, [
          ...(bySize.get(stat.size) ?? []),
          relative(root, path),
        ])
    }
  }
  return (data: Buffer) =>
    bySize
      .get(data.length)
      ?.find((name) => data.equals(readFileSync(join(root, name))))
}

export function checkOutput(
  root: string,
  shell: string,
  dir: string,
  off: boolean,
  graph = packages(root)
) {
  const files = JSON.parse(
    readFileSync(dir + ".licences.json", "utf8")
  ) as Record<string, Output>
  if (!existsSync(dir))
    throw new Error(`${dir}: missing output. Rebuild the shell.`)
  const initial = startup(files, dir)
  const copied = copies(root, graph)
  const scanned = new Set<string>()
  for (const file of globSync("**/*", { cwd: dir, withFileTypes: true })) {
    if (file.isSymbolicLink())
      throw new Error(
        `${file.name}: replace output symlink with a tracked asset.`
      )
    if (!file.isFile()) continue
    const path = join(file.parentPath, file.name)
    const name = relative(dir, path)
    const data = readFileSync(path)
    const text = data.toString("latin1")
    const notice =
      name === "third-party-notices.txt" &&
      !initial.has(name) &&
      !data.includes(0)
    const from = copied(data)
    const atStartup = initial.has(name)
    const fail = (what: string): never => {
      throw new Error(
        `${relative(root, path)}: ${what}. Remove it or replace the source.`
      )
    }
    if (
      /packages\.ttb$|CJKfntef\.sty/i.test(from ?? name) ||
      text.includes("CJKfntef.sty")
    )
      fail("GPL test fixture packages.ttb")
    if (
      text.includes("LiberationFontLicense") ||
      data.includes(Buffer.from("LiberationFontLicense", "utf16le").swap16())
    )
      fail("GPL PDF.js Liberation font")
    if (
      off &&
      ((from && !from.includes("rtex-engine")) ||
        /texyon|bibtex.*\.wasm/i.test(name) ||
        /texyon_wasm|texyon-pack|@texyon\/wasm|createTexyonDriver|bibtex[-\w]*\.wasm/i.test(
          text
        ))
    )
      fail("Texyon disabled: " + (from ?? name))
    const sources = files[name]?.sources ?? []
    if (!sources.length && !notice) {
      const asset = join(shell, "public", name)
      if (!existsSync(asset) || !readFileSync(asset).equals(data))
        fail("unknown origin, record it in the build manifest")
      sources.push(relative(shell, asset))
    }
    let approved = false
    for (const source of sources) {
      const absolute = resolve(shell, source)
      if (!existsSync(absolute)) {
        if (/^(?:rolldown|vite)\//.test(source)) continue
        fail("missing source " + source)
      }
      const real = realpathSync(absolute)
      const owner = /^(.*\/node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(real)?.[1]
      const isTexyon =
        real.startsWith(graph.engine + sep) || (!!owner && owner === graph.wasm)
      // The driver itself is ours, but only this file of it may load early.
      const isRtex =
        (!!owner && owner === graph.rtexEngine) ||
        (real.startsWith(graph.rtex + sep) &&
          relative(graph.rtex, real) !== join("src", "storage.ts"))
      const isEngine = isTexyon || isRtex
      if (isRtex) {
        if (atStartup) fail("realtime-tex in static imports -> " + source)
        approved = true
      }
      if (isTexyon) {
        if (off || atStartup)
          fail(
            (off ? "Texyon disabled" : "Texyon in static imports") +
              " -> " +
              source
          )
        approved = true
      }
      if (scanned.has(real)) continue
      scanned.add(real)
      const chain = owner
        ? graph.visit(owner, relative(root, path))
        : "workspace"
      if (real.endsWith("/packages.ttb")) fail("GPL test fixture " + source)
      if (owner?.endsWith("/tm-grammars")) {
        const list = readFileSync(
          join(root, "packages/editor/THIRD_PARTY_NOTICES.txt"),
          "utf8"
        )
        if (!list.split("\n").includes("Grammar: " + basename(real, ".json")))
          fail(chain + " -> unreviewed grammar " + source)
      }
      if (!isEngine && !notice) {
        const match = readFileSync(real, "latin1").match(marker)
        if (match) fail(chain + " -> " + source + " contains " + match[0])
      }
    }
    if (from && !approved) fail("unattributed copy " + from)
    const hit = text.match(marker)
    if (hit && !notice && !approved) fail("GPL-family marker " + hit[0])
  }
}

if (import.meta.main) {
  const root = process.cwd()
  const graph = packages(root)
  const off = process.argv.includes("--off")
  if (!off) {
    graph.check()
    checkNotices(root)
    const desktop = join(root, "apps/desktop")
    // Each is a build with a manifest of its own, and Texyon is in neither.
    for (const part of ["page", "main"]) {
      checkOutput(root, desktop, join(desktop, "dist", part), true, graph)
    }
  }
  const web = join(root, "apps/web")
  checkOutput(
    root,
    web,
    join(web, off ? "node_modules/.cache/without-texyon" : "dist"),
    off,
    graph
  )
  console.log(
    off
      ? "Web output without Texyon passed."
      : "Production dependencies and both shells passed."
  )
}
