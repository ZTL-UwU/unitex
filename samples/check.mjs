#!/usr/bin/env node
import { spawnSync } from "node:child_process"
import console from "node:console"
import {
  accessSync,
  constants,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { basename, delimiter, dirname, extname, join, resolve } from "node:path"
import process from "node:process"
import { fileURLToPath } from "node:url"

const SAMPLES_DIR = dirname(fileURLToPath(import.meta.url))
const MANIFEST_PATH = join(SAMPLES_DIR, "manifest.json")
const BUILD_TIMEOUT_MS = 60_000
const PROBE_TIMEOUT_MS = 10_000

const programCache = new Map()
const packageCache = new Map()
let systemFontsCache = null
let typstFontsCache = null

function hasProgram(name) {
  if (programCache.has(name)) return programCache.get(name)
  const pathEnv = process.env.PATH ?? ""
  let found = false
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue
    const candidate = join(dir, name)
    try {
      accessSync(candidate, constants.X_OK)
      found = true
      break
    } catch {
      // keep searching
    }
  }
  programCache.set(name, found)
  return found
}

function hasLatexPackage(pkg) {
  if (packageCache.has(pkg)) return packageCache.get(pkg)
  if (!hasProgram("kpsewhich")) {
    packageCache.set(pkg, false)
    return false
  }
  const target = pkg.includes(".") ? pkg : `${pkg}.sty`
  const result = spawnSync("kpsewhich", [target], {
    encoding: "utf8",
    timeout: PROBE_TIMEOUT_MS,
  })
  const found = result.status === 0 && result.stdout.trim().length > 0
  packageCache.set(pkg, found)
  return found
}

function getSystemFonts() {
  if (systemFontsCache) return systemFontsCache
  systemFontsCache = new Set()
  if (!hasProgram("fc-list")) return systemFontsCache
  const result = spawnSync("fc-list", [":", "family"], {
    encoding: "utf8",
    timeout: PROBE_TIMEOUT_MS,
  })
  if (result.status !== 0) return systemFontsCache
  for (const line of result.stdout.split("\n")) {
    for (const part of line.split(",")) {
      const name = part.trim()
      if (name) systemFontsCache.add(name.toLowerCase())
    }
  }
  return systemFontsCache
}

function getTypstFonts() {
  if (typstFontsCache) return typstFontsCache
  typstFontsCache = new Set()
  if (!hasProgram("typst")) return typstFontsCache
  const result = spawnSync("typst", ["fonts"], {
    encoding: "utf8",
    timeout: PROBE_TIMEOUT_MS,
  })
  if (result.status !== 0) return typstFontsCache
  for (const line of result.stdout.split("\n")) {
    const name = line.trim()
    if (name) typstFontsCache.add(name.toLowerCase())
  }
  return typstFontsCache
}

function checkNeeds(sample) {
  const missing = []
  const { programs = [], packages = [], fonts = [] } = sample.needs ?? {}
  for (const prog of programs) {
    if (!hasProgram(prog)) missing.push(`program: ${prog}`)
  }
  if (sample.requirement.language === "latex") {
    for (const pkg of packages) {
      if (!hasLatexPackage(pkg)) missing.push(`package: ${pkg}`)
    }
  }
  if (fonts.length > 0) {
    const available =
      sample.requirement.language === "typst"
        ? getTypstFonts()
        : getSystemFonts()
    for (const font of fonts) {
      if (!available.has(font.toLowerCase())) missing.push(`font: ${font}`)
    }
  }
  return missing
}

function countPdfPages(pdfPath) {
  if (hasProgram("pdfinfo")) {
    const res = spawnSync("pdfinfo", [pdfPath], {
      encoding: "utf8",
      timeout: PROBE_TIMEOUT_MS,
    })
    if (res.status === 0) {
      const match = /^Pages:\s+(\d+)/m.exec(res.stdout)
      if (match) return Number(match[1])
    }
  }
  const bytes = readFileSync(pdfPath, "latin1")
  const matches = bytes.match(/\/Type\s*\/Page\b(?!s)/g)
  return matches ? matches.length : null
}

/**
 * TeX wraps lines in its .log file at 79 characters. Join 79-char lines with
 * their continuation so substrings spanning a wrap boundary still match.
 */
function unwrapTexLog(log) {
  const lines = log.split(/\r?\n/)
  const out = []
  let current = ""
  for (const line of lines) {
    if (current.length > 0) {
      current += line
      if (line.length !== 79) {
        out.push(current)
        current = ""
      }
    } else if (line.length === 79) {
      current = line
    } else {
      out.push(line)
    }
  }
  if (current.length > 0) out.push(current)
  return out.join("\n")
}

/** How far below a `! LaTeX Error` TeX prints the file and line it stopped at. */
const MAX_LINES_TO_LOCATION = 12

/**
 * An error is `./file.tex:3: message`. If TeX stops to ask for a file name, it
 * is `! message`, and the next `./file.tex:3:` below says where. The message
 * and its location must belong together, so that a wrong path or line fails.
 */
function checkLatexDiagnostic(diag, log) {
  const lines = log.split("\n")
  const reports = lines.flatMap((line, i) =>
    line.includes(diag.message) ? [i] : []
  )
  if (reports.length === 0) {
    return `missing message ${JSON.stringify(diag.message)}`
  }

  if (diag.severity === "warning") {
    // A warning names its line but not its file.
    const found = reports.some((i) =>
      new RegExp(`on input line ${diag.line}\\b`).test(lines[i])
    )
    return found ? null : `missing warning line ${diag.line}`
  }

  const location = /^(?:\.\/)?(.+?):(\d+): /
  const found = reports.some((i) => {
    const below = lines[i].startsWith("! ") ? MAX_LINES_TO_LOCATION : 0
    const located = lines
      .slice(i, i + below + 1)
      .map((line) => location.exec(line))
      .find((match) => match !== null)
    return located?.[1] === diag.path && Number(located[2]) === diag.line
  })
  return found ? null : `missing error location ${diag.path}:${diag.line}`
}

function parseTypstDiagnostics(stderr) {
  const found = []
  const re = /^(.+?):(\d+):(\d+): (error|warning): (.+)$/
  for (const line of stderr.split(/\r?\n/)) {
    const match = re.exec(line.trim())
    if (!match) continue
    found.push({
      path: match[1].replaceAll("\\", "/"),
      line: Number(match[2]),
      column: Number(match[3]),
      severity: match[4],
      message: match[5],
    })
  }
  return found
}

function runLatexSample(sample, workDir, outDir) {
  const engineFlags = {
    pdflatex: "-pdf",
    xelatex: "-pdfxe",
    lualatex: "-pdflua",
  }
  const flag = engineFlags[sample.requirement.engine]
  const args = [
    "-norc",
    "-no-shell-escape",
    "-interaction=nonstopmode",
    "-file-line-error",
    flag,
    `-outdir=${outDir}`,
    sample.requirement.main,
  ]
  const res = spawnSync("latexmk", args, {
    cwd: workDir,
    encoding: "utf8",
    timeout: BUILD_TIMEOUT_MS,
  })
  if (res.error) {
    return { failures: [`failed to run latexmk: ${res.error.message}`] }
  }
  const stem = basename(
    sample.requirement.main,
    extname(sample.requirement.main)
  )
  const pdfPath = join(outDir, `${stem}.pdf`)
  const logPath = join(outDir, `${stem}.log`)
  const rawLog = existsSync(logPath)
    ? readFileSync(logPath, "utf8")
    : `${res.stdout ?? ""}\n${res.stderr ?? ""}`
  const unwrappedLog = unwrapTexLog(rawLog)

  const failures = []
  const succeeded = res.status === 0
  if (sample.expect === "ok" && !succeeded) {
    failures.push(`expected ok, got exit code ${res.status}`)
  } else if (sample.expect === "error" && succeeded) {
    failures.push("expected error, but latexmk exited 0")
  }

  if (sample.expect === "ok") {
    if (!existsSync(pdfPath)) {
      failures.push("expected PDF output was not produced")
    } else if (typeof sample.pages === "number") {
      const pages = countPdfPages(pdfPath)
      if (pages !== sample.pages) {
        failures.push(`expected ${sample.pages} page(s), got ${pages}`)
      }
    }
  }

  for (const diag of sample.diagnostics ?? []) {
    const problem = checkLatexDiagnostic(diag, unwrappedLog)
    if (problem) failures.push(problem)
  }
  return { failures }
}

function runTypstSample(sample, workDir, outDir) {
  const pdfPath = join(outDir, "output.pdf")
  const args = [
    "compile",
    "--diagnostic-format",
    "short",
    sample.requirement.main,
    pdfPath,
  ]
  const res = spawnSync("typst", args, {
    cwd: workDir,
    encoding: "utf8",
    timeout: BUILD_TIMEOUT_MS,
  })
  if (res.error) {
    return { failures: [`failed to run typst: ${res.error.message}`] }
  }

  const failures = []
  const succeeded = res.status === 0
  if (sample.expect === "ok" && !succeeded) {
    failures.push(`expected ok, got exit code ${res.status}`)
  } else if (sample.expect === "error" && succeeded) {
    failures.push("expected error, but typst exited 0")
  }

  if (sample.expect === "ok") {
    if (!existsSync(pdfPath)) {
      failures.push("expected PDF output was not produced")
    } else if (typeof sample.pages === "number") {
      const pages = countPdfPages(pdfPath)
      if (pages !== sample.pages) {
        failures.push(`expected ${sample.pages} page(s), got ${pages}`)
      }
    }
  }

  const actualDiags = parseTypstDiagnostics(res.stderr ?? "")
  for (const expected of sample.diagnostics ?? []) {
    const matched = actualDiags.some(
      (actual) =>
        actual.severity === expected.severity &&
        actual.path === expected.path &&
        actual.line === expected.line &&
        actual.message.includes(expected.message)
    )
    if (!matched) {
      failures.push(
        `missing diagnostic ${expected.severity} at ${expected.path}:${expected.line} containing ${JSON.stringify(expected.message)}`
      )
    }
  }
  return { failures }
}

function main() {
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8"))
  const filter = process.argv.slice(2)
  const samples =
    filter.length > 0
      ? manifest.samples.filter((s) => filter.includes(s.id))
      : manifest.samples

  const tempRoot = mkdtempSync(join(tmpdir(), "unitex-samples-"))
  let passed = 0
  let failed = 0
  let skipped = 0

  try {
    for (const sample of samples) {
      const missing = checkNeeds(sample)
      if (missing.length > 0) {
        skipped += 1
        console.log(`SKIPPED ${sample.id} (missing ${missing.join(", ")})`)
        continue
      }

      const workDir = join(tempRoot, sample.id, "src")
      const outDir = join(tempRoot, sample.id, "out")
      cpSync(resolve(SAMPLES_DIR, sample.folder), workDir, { recursive: true })
      mkdirSync(outDir, { recursive: true })

      const { failures } =
        sample.requirement.language === "latex"
          ? runLatexSample(sample, workDir, outDir)
          : runTypstSample(sample, workDir, outDir)

      if (failures.length === 0) {
        passed += 1
        console.log(`PASS    ${sample.id}`)
      } else {
        failed += 1
        console.log(`FAIL    ${sample.id}: ${failures.join("; ")}`)
      }
    }
  } finally {
    rmSync(tempRoot, { recursive: true, force: true })
  }

  console.log(
    `\nSummary: ${passed} passed, ${failed} failed, ${skipped} skipped (${samples.length} total)`
  )
  process.exitCode = failed > 0 ? 1 : 0
}

main()
