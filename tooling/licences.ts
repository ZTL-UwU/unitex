import { createHash } from "node:crypto"
import {
  existsSync,
  readdirSync,
  globSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs"
import { basename, join, relative, resolve, sep } from "node:path"
import type { Output } from "./licence-manifest.ts"
import { packageFolder, textOf } from "./notices.ts"
import { brotliDecompressSync, gunzipSync } from "node:zlib"
import { hasEngine } from "../apps/web/vite/engine-switch.ts"
import { checkOffers, checkRtex } from "./licence-rtex.ts"
import { packages } from "./licence-packages.ts"

// Bare "gpl" also occurs as a language extension in Typst and as three
// coincidental bytes in NewCM. Look for licence wording or a version in code.
const marker =
  /\b[al]gpl\b|\b[al]?gpl(?:[- ]?v?\d|[- ](?:only|licensed|licen[cs]e))|(?:licen[cs]e(?:-identifier)?|GNU)[: ]+\s*[al]?gpl\b|GNU\s+(?:(?:Affero|Lesser|Library)\s+)?General\s+Public\s+Licen[cs]e|gnu\.org\/licenses\/(?:old-licenses\/)?[al]?gpl/i

const notices = [
  "compiler-typst/fonts/LICENSES.txt",
  "compiler-api/src/display-list/LICENSE-realtime-tex.txt",
  "compiler-rtex/THIRD_PARTY_NOTICES.txt",
  "compiler-tex/THIRD_PARTY_NOTICES.txt",
  "compiler-texyon/THIRD_PARTY_NOTICES.txt",
  "bibtex/THIRD_PARTY_NOTICES.txt",
  "compiler-rtex/test/texlive/LICENSES.txt",
  "compiler-tex/test/texlive/LICENSES.txt",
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
      /(?:<(?:script|link)\b[^>]*?\b(?:src|href)\s*=\s*["']?|\bimport\s*\(\s*["'`])(?:\.\/|\/)?([^"'\s>`?#]+)/gi
    ))
      add(link[1]!)
  }
  const worker = join(dir, "sw.js")
  if (existsSync(worker)) {
    const first = /^const FIRST = (.+)$/m.exec(
      readFileSync(worker, "utf8")
    )?.[1]
    if (!first) throw new Error("Cannot check startup files in sw.js")
    for (const path of JSON.parse(first) as string[])
      add(path.replace(/^\//, ""))
  }
  return loaded
}

// Check copied files too, even if someone renames them or puts them in public/.
function copies(
  root: string,
  { engine, wasm, rtexEngine, texEngine }: ReturnType<typeof packages>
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
    [rtexEngine, ["**/*"]],
    [texEngine, ["**/*"]],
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

// Static hosts also serve precompressed files. Brotli has no magic number.
function unpack(name: string, data: Buffer) {
  const options = { maxOutputLength: 64 * 1024 * 1024 }
  if (data[0] === 31 && data[1] === 139) return gunzipSync(data, options)
  if (/\.br$/i.test(name)) return brotliDecompressSync(data, options)
  return data
}

// Allow tiny feature probes. Even hash.wasm, the smallest engine binary,
// occupies over 1,100 base64 characters.
const inlineWasm = /AGFzbQ[A-Za-z0-9+/_-]{1000}/

export function checkOutput(
  root: string,
  shell: string,
  dir: string,
  off: boolean,
  graph = packages(root),
  rtexEnabled = !off
) {
  const files = JSON.parse(
    readFileSync(dir + ".licences.json", "utf8")
  ) as Record<string, Output>
  if (!existsSync(dir))
    throw new Error(`${dir}: missing output. Rebuild the shell.`)
  const initial = startup(files, dir)
  const copied = copies(root, graph)
  const bibtex = join(root, "packages/bibtex")
  const bibtexAsset = join(bibtex, "assets/bibtex.wasm")
  const bibtexBytes = existsSync(bibtexAsset) ? readFileSync(bibtexAsset) : null
  let bibtexCopies = 0
  let hasTexyon = false
  const rtexOutputs = new Set<string>()
  const chunks = new Map<string, string[]>()
  const scanned = new Set<string>()
  for (const file of readdirSync(dir, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (file.isSymbolicLink())
      throw new Error(
        `${file.name}: replace output symlink with a tracked asset.`
      )
    if (!file.isFile()) continue
    const path = join(file.parentPath, file.name)
    const name = relative(dir, path).split(sep).join("/")
    const data = readFileSync(path)
    const digest = createHash("sha256").update(data).digest("hex")
    chunks.set(digest, [...(chunks.get(digest) ?? []), name])
    const content = unpack(name, data)
    const text = content.toString("latin1")
    const notice =
      name === "third-party-notices.txt" &&
      !initial.has(name) &&
      !data.includes(0)
    const from =
      copied(data) ?? (content !== data ? copied(content) : undefined)
    const rtexCopy =
      from &&
      graph.rtexEngine &&
      resolve(root, from).startsWith(graph.rtexEngine + sep)
    const texCopy =
      from &&
      graph.texEngine &&
      resolve(root, from).startsWith(graph.texEngine + sep)
    const atStartup = initial.has(name)
    const fail = (what: string): never => {
      throw new Error(
        `${relative(root, path)}: ${what}. Remove it or replace the source.`
      )
    }
    if (
      !rtexEnabled &&
      (rtexCopy ||
        /@unitex\/rtex-engine|createRtexDriver|rtex-worker-[\w-]+\.js/.test(
          text
        ))
    )
      fail("realtime-tex disabled")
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
      ((from && !rtexCopy && !texCopy) ||
        /texyon/i.test(name) ||
        /texyon_wasm|texyon-pack|@texyon\/wasm|createTexyonDriver/i.test(text))
    )
      fail("Texyon disabled: " + (from ?? name))
    if (bibtexBytes?.equals(content)) {
      if ((off && !rtexEnabled) || atStartup) fail("unexpected BibTeX")
      if (
        !files[name]?.sources.some(
          (source) => realpathSync(resolve(shell, source)) === bibtexAsset
        )
      )
        fail("unattributed BibTeX")
      bibtexCopies++
    }
    const sources = files[name]?.sources ?? []
    if (!sources.length && !notice) {
      const asset = join(shell, "public", name)
      if (!existsSync(asset) || !readFileSync(asset).equals(data))
        fail("unknown origin, record it in the build manifest")
      sources.push(relative(shell, asset))
    }
    let texyon = false
    let rtex = false
    let tex = false
    let attributed = false
    for (const source of sources) {
      const absolute = resolve(shell, source)
      if (!existsSync(absolute)) {
        if (/^(?:rolldown|vite)\//.test(source)) continue
        fail("missing source " + source)
      }
      const real = realpathSync(absolute)
      if (from && real === resolve(root, from)) attributed = true
      const owner = packageFolder(real)?.split("/").join(sep)
      if (real.startsWith(bibtex + sep) && ((off && !rtexEnabled) || atStartup))
        fail("unexpected BibTeX")
      const isTexyon =
        (real.startsWith(graph.engine + sep) &&
          !(
            shell === join(root, "apps/server") &&
            real === join(graph.engine, "src/policy.ts")
          )) ||
        (!!owner && owner === graph.wasm)
      // Only the cleanup and worker policy are independent of the engine.
      const isRtex =
        (!!owner && owner === graph.rtexEngine) ||
        (real.startsWith(graph.rtex + sep) &&
          !["storage.ts", "policy.ts"].some(
            (file) => real === join(graph.rtex, "src", file)
          ))
      const isTex =
        (!!owner && owner === graph.texEngine) ||
        (real.startsWith(graph.tex + sep) &&
          !["storage.ts", "policy.ts"].some(
            (file) => real === join(graph.tex, "src", file)
          ))
      const isEngine = isTexyon || isRtex || isTex
      if (isRtex) {
        if (atStartup) fail("realtime-tex in static imports -> " + source)
        if (!rtexEnabled) fail("realtime-tex disabled -> " + source)
        rtex = true
        rtexOutputs.add(name)
      }
      if (isTex) {
        if (atStartup) fail("tex engine in static imports -> " + source)
        if (
          shell === join(root, "apps/server") ||
          shell === join(root, "apps/desktop")
        )
          fail("tex engine not allowed in this build -> " + source)
        tex = true
      }
      if (isTexyon) {
        if (off || atStartup)
          fail(
            (off ? "Texyon disabled" : "Texyon in static imports") +
              " -> " +
              source
          )
        hasTexyon = true
        texyon = true
      }
      if (scanned.has(real)) continue
      scanned.add(real)
      const chain = owner
        ? graph.visit(owner, relative(root, path))
        : "workspace"
      if (basename(real) === "packages.ttb") fail("GPL test fixture " + source)
      if (owner && basename(owner) === "tm-grammars") {
        const list = readFileSync(
          join(root, "packages/editor/THIRD_PARTY_NOTICES.txt"),
          "utf8"
        )
        if (
          !list.split(/\r?\n/).includes("Grammar: " + basename(real, ".json"))
        )
          fail(chain + " -> unreviewed grammar " + source)
      }
      if (!isEngine && !notice) {
        const bytes = unpack(real, readFileSync(real))
        if (inlineWasm.test(bytes.toString("latin1")))
          fail(source + " contains inline WebAssembly")
        const copy = !from && copied(bytes)
        if (copy && real !== resolve(root, copy))
          fail(source + " copies " + copy)
        const match = bytes.toString("latin1").match(marker)
        if (match) fail(chain + " -> " + source + " contains " + match[0])
      }
    }
    if (rtex && files[name]?.sha256 && files[name].sha256 !== digest)
      fail("changed engine script")
    if ((rtex && texyon) || (tex && texyon) || (tex && rtex))
      fail("mixed LaTeX engines")
    const approved = rtex || texyon || tex
    if (!approved && inlineWasm.test(text)) fail("inline WebAssembly")
    if (from && (!approved || !attributed)) fail("unattributed copy " + from)
    const hit = text.match(marker)
    if (hit && !notice && !approved) fail("GPL-family marker " + hit[0])
  }
  for (const names of chunks.values())
    if (names.length > 1 && names.some((name) => rtexOutputs.has(name)))
      throw new Error("Duplicate engine output: " + names.join(", "))
  if (rtexEnabled)
    checkRtex(shell, dir, files, graph.rtex, graph.rtexEngine, rtexOutputs)
  if (rtexEnabled || hasTexyon) {
    if (bibtexBytes) {
      if (bibtexCopies !== 1)
        throw new Error("Missing, changed or duplicate BibTeX")
      const notices = join(dir, "third-party-notices.txt")
      if (
        !existsSync(notices) ||
        !textOf(notices).includes(
          textOf(join(bibtex, "THIRD_PARTY_NOTICES.txt"))
        )
      )
        throw new Error("Missing BibTeX notices")
    }
    checkOffers(
      dir,
      graph.rtex,
      rtexEnabled ? graph.rtexEngine : undefined,
      hasTexyon ? join(graph.engine, "THIRD_PARTY_NOTICES.txt") : undefined
    )
  }
}

export function checkWeb(root: string, off: boolean, graph = packages(root)) {
  const web = join(root, "apps/web")
  checkOutput(
    root,
    web,
    join(web, off ? "node_modules/.cache/without-latex" : "dist"),
    off || !hasEngine("UNITEX_TEXYON"),
    graph,
    !off && hasEngine("UNITEX_RTEX")
  )
}

if (import.meta.main) {
  const root = process.cwd()
  const graph = packages(root)
  const off = process.argv.includes("--off")
  if (!off) {
    graph.check()
    checkNotices(root)
    const server = join(root, "apps/server")
    checkOutput(root, server, join(server, "dist"), true, graph)
    if (!process.argv.includes("--server")) {
      const desktop = join(root, "apps/desktop")
      // Each is a build with a manifest of its own, and Texyon is in neither.
      for (const part of ["page", "main"]) {
        checkOutput(root, desktop, join(desktop, "dist", part), true, graph)
      }
    }
  }
  checkWeb(root, off, graph)
  console.log(
    off
      ? "Web output without either LaTeX engine passed."
      : "Production dependencies and build outputs passed."
  )
}
