import {
  diagnosticFileSchema,
  type Diagnostic,
  type DiagnosticFile,
} from "@unitex/compiler-api"

export interface LogContext {
  /** Paths from the compiled snapshot, relative to its root. */
  files: Iterable<string>
  /** Compiler working directory relative to the root. Defaults to the root. */
  cwd?: string
  /** Absolute build root, for compilers that print absolute paths. */
  root?: string
  /** TeX's max_print_line in bytes. Defaults to 79. */
  maxPrintLine?: number
}

const limit = 4096
const controls = /[\p{Cc}\p{Cs}\u2028\u2029\u202a-\u202e\u2066-\u2069]/gu
const basename = (name: string) =>
  name.split(/[/\\]/).at(-1)!.replace(controls, "").trim()

// Strip the whole path, including spaces. Keep relative names and TeX commands.
function clean(text: string) {
  return text
    .replace(controls, " ")
    .replace(/(?:[a-z]:[/\\]|\\\\|(?<![\w.])\/)(?=\S)[^'"`<>]*/gi, "[path]")
    .trim()
}

function normalize(path: string) {
  const names: string[] = []
  for (const part of path.replaceAll("\\", "/").split("/")) {
    if (part === ".." && names.length && names.at(-1) !== "..") names.pop()
    else if (part && part !== ".") names.push(part)
  }
  return names.join("/").normalize("NFC")
}

function resolver({ files, cwd = "", root }: LogContext) {
  const project = new Set(files)
  const prefix = root ? normalize(root) : undefined
  return (raw: string): DiagnosticFile | null => {
    const name = raw.replace(/^"|"$/g, "")
    const absolute = /^(?:[a-z]:)?[/\\]/i.test(name)
    let path = normalize(absolute ? name : cwd + "/" + name)
    if (absolute && prefix && path.startsWith(prefix + "/"))
      path = path.slice(prefix.length + 1)
    else if (absolute && prefix !== "") path = ""
    if (project.has(path)) {
      const parsed = diagnosticFileSchema.safeParse({ in: "project", path })
      if (parsed.success) return parsed.data
    }
    const leaf = basename(name)
    return leaf ? { in: "toolchain", name: leaf } : null
  }
}

function missing(message: string): Diagnostic["missing"] {
  const pkg = /File [`'"]([^`'"]+\.(?:sty|cls))['"] not found/i.exec(message)
  if (pkg) return { kind: "package", name: basename(pkg[1]!) }
  const font = /font ["']([^"']+)["'] (?:cannot be found|not found)/i.exec(
    message
  )
  const metric = message.includes("not loadable")
    ? /Font [^ =]+=([^ ]+)/.exec(message)
    : null
  const name = basename(font?.[1] ?? metric?.[1] ?? "")
  return name ? { kind: "font", name } : undefined
}

class Reports {
  readonly items: Diagnostic[] = []
  readonly seen = new Set<string>()
  truncated = false

  full() {
    if (this.items.length < 200) return false
    this.truncated = true
    return true
  }

  add(
    severity: Diagnostic["severity"],
    message: string,
    file: DiagnosticFile | null = null,
    line = 0,
    hints: string[] = []
  ) {
    if (this.full()) return
    const install = missing(message.slice(0, limit))
    if (message.length > limit) this.truncated = true
    message = clean(message.slice(0, limit)).slice(0, limit)
    const range =
      file && Number.isSafeInteger(line) && line > 0 ? { line } : null
    const key = JSON.stringify([severity, message, file, range])
    if (this.seen.has(key)) return
    this.seen.add(key)
    const item: Diagnostic = {
      severity,
      message,
      file,
      range,
      hints: hints.map((hint) => clean(hint).slice(0, limit)).filter(Boolean),
    }
    if (install) item.missing = install
    this.items.push(item)
  }

  finish() {
    if (this.truncated)
      this.items.push({
        severity: "warning",
        message:
          "Log diagnostics truncated (200 reports, 4096 characters per message, 32 context lines).",
        file: null,
        range: null,
        hints: [],
      })
    return this.items
  }
}

const located = /^(?:([a-z]:[/\\])?([^:]+)):(\d+): (.*)$/i
const notice =
  /^(?:LaTeX(?: Font|3)?|Package \S+|Class \S+) (Warning|Error)(?: \([^)]*\))?:/
const box = /^(?:Over|Under)full \\[hv]box/
const boundary =
  /^(?:!|l\.\d|error:|warning:|Missing character:|\("?\.?\.?\/|Here is how much|See the |Type {2}H )/

// Avoid splitting a huge log into an array. Decode across soft breaks so even
// a UTF-8 sequence interrupted by TeX's newline survives.
function* lines(log: string | Uint8Array, width: number, reports: Reports) {
  const decoder = new TextDecoder()
  const encoder = new TextEncoder()
  // LuaTeX breaks some lines one byte later than the other engines.
  const banner = "This is Lua"
  const isLua =
    typeof log === "string"
      ? log.startsWith(banner)
      : decoder.decode(log.subarray(0, banner.length)) === banner
  const isFull = (length: number) =>
    length === width || (isLua && length === width + 1)
  let pending = ""
  for (let start = 0; start < log.length;) {
    const lf =
      typeof log === "string"
        ? log.indexOf("\n", start)
        : log.indexOf(10, start)
    let end = lf < 0 ? log.length : lf
    if (log[end - 1] === "\r" || log[end - 1] === 13) end--
    const stop = Math.min(start + limit, end)
    if (stop < end) reports.truncated = true
    let part: string
    let wraps: boolean
    if (typeof log === "string") {
      part = log.slice(start, stop)
      wraps =
        width > 0 &&
        isFull(
          /[\u0080-\uffff]/.test(part)
            ? encoder.encode(part).length
            : part.length
        )
    } else {
      wraps = isFull(end - start) && lf >= 0
      part = decoder.decode(log.subarray(start, stop), { stream: wraps })
    }
    start = lf < 0 ? log.length : lf + 1
    // A full line can also be a real line. Prefer a clear new record.
    if (
      pending &&
      (!part ||
        boundary.test(part) ||
        notice.test(part) ||
        box.test(part) ||
        (located.test(part) && !/^(?:[a-z]:)?[./\\]/i.test(pending)))
    ) {
      yield pending
      pending = ""
    }
    if (pending.length + part.length > limit) reports.truncated = true
    pending = (pending + part).slice(0, limit)
    if (!wraps) {
      yield pending
      pending = ""
    }
  }
  if (pending) yield pending + decoder.decode()
}

// TeX interleaves page marks, banners and file events on one line. After it
// opens or closes a file, it prints only another such event, a page mark, a font
// or a new line. With anything else behind it, a parenthesis is prose, which is
// balanced within its line: `(version 2.09)`, `:-)`.
const next = String.raw`(?= *(?:[[\](<{]|$))`
const opening = new RegExp(
  String.raw`\((?:"([^"]+)"|((?:[^()"\s]| (?! )|\([^()]*\))+?\.[a-z0-9]{1,12}))(?:(?=\)+${next})|${next})`,
  "iy"
)
const closing = /\)+/y
const event = new RegExp(next, "y")
// A package's message goes on: `(name)     text`. Its parentheses may span lines.
const continued = /^\([\w.-]+\) {2}/
function track(
  text: string,
  stack: (DiagnosticFile | null)[],
  resolve: ReturnType<typeof resolver>
) {
  if (continued.test(text)) return
  let depth = 0
  for (let i = 0; i < text.length; i++) {
    if (text[i] === ")") {
      closing.lastIndex = i
      const count = closing.exec(text)![0].length
      const files = Math.max(0, count - depth)
      depth = Math.max(0, depth - count)
      i += count - 1
      event.lastIndex = i + 1
      // A package can also print a message right behind its closing parenthesis.
      if (files && (event.test(text) || stack.at(-1)?.in === "toolchain"))
        stack.length = Math.max(0, stack.length - files)
    } else if (text[i] === "(") {
      if (depth) {
        depth++
        continue
      }
      opening.lastIndex = i
      const match = opening.exec(text)
      if (match) {
        if (stack.length >= 256) {
          stack.length = 0
          return
        }
        stack.push(resolve(match[1] ?? match[2]!))
        i = opening.lastIndex - 1
      } else {
        if (i === 0 && /^\("?(?:\.{0,2}\/|$)/.test(text)) stack.length = 0
        depth++
      }
    }
  }
}

/**
 * Parse the last TeX transcript or Tectonic output. Pass raw bytes if TeX
 * may have wrapped inside a UTF-8 character. Log records are unauthenticated:
 * a document can imitate any record, including a complete file opening.
 */
export function parseLatexLog(
  log: string | Uint8Array,
  context: LogContext
): Diagnostic[] {
  const resolve = resolver(context)
  const stack: (DiagnosticFile | null)[] = []
  const reports = new Reports()
  let current: Diagnostic | undefined
  let boxContents = false
  let source = false
  let help = false
  let count = 0
  function flush() {
    if (!current) return
    const { severity, message, file, range, hints } = current
    const line =
      range?.line ??
      Number(/(?:on input line|at lines?) (\d+)/.exec(message)?.[1])
    reports.add(severity, message, file, line, hints)
    current = undefined
  }
  for (const text of lines(log, context.maxPrintLine ?? 79, reports)) {
    if (reports.full()) break
    // Box dumps contain arbitrary document text, including apparent files.
    if (boxContents) {
      if (/^\s*(?:\[\]|\\|\.\\)/.test(text)) continue
      boxContents = false
    }
    if (!current && text.length < 2 && text !== ")" && text !== "(") continue
    const prefix = /^(?:Latexmk: )?(error|warning): /i.exec(text)
    const body = prefix ? text.slice(prefix[0].length) : text
    const candidate = located.exec(body)
    const named = candidate && resolve((candidate[1] ?? "") + candidate[2]!)
    const location =
      named && (named.in === "project" || /\.[a-z0-9]+$/i.test(named.name))
        ? candidate
        : null
    const message = location?.[4] ?? body.replace(/^! +/, "")
    const type = notice.exec(message)
    const info = box.test(message)
    const warning =
      prefix?.[1]?.toLowerCase() === "warning" ||
      type?.[1] === "Warning" ||
      message.startsWith("Missing character:")
    if (
      prefix ||
      location ||
      type ||
      warning ||
      info ||
      /^! |^Emergency stop|^\s*==> Fatal error|^Fatal error/i.test(text)
    ) {
      boxContents = info
      const file = location ? named : (stack.at(-1) ?? null)
      if (location && file?.in === "project") {
        const index = stack.findLastIndex(
          (f) => f?.in === "project" && f.path === file.path
        )
        if (index >= 0) stack.length = index + 1
        else {
          stack.length = 0
          stack.push(file)
        }
      }
      // Missing files are reported before TeX asks for a replacement.
      // Only the subsequent emergency stop carries the location.
      if (
        current &&
        current.hints.length < 32 &&
        message.startsWith("Emergency stop") &&
        /File [`'"][^`'"]+['"] not found/.test(current.message)
      ) {
        if (location) {
          current.file = file
          current.range = { line: Number(location[3]) }
        }
        current.hints.push(message)
        continue
      }
      flush()
      current = {
        severity: info ? "info" : warning ? "warning" : "error",
        message,
        file,
        range: location ? { line: Number(location[3]) } : null,
        hints: [],
      }
      help = false
      source = false
      count = 0
      continue
    }
    if (current && ++count > 32) reports.truncated = true
    else if (current) {
      const continuation = /^\([\w.-]+\) +([^ ].*)/.exec(text)
      if (continuation && !source) {
        current.message += " " + continuation[1]
        continue
      }
      const line = /^l\.(\d+)\b/.exec(text)
      if (line && current.severity === "error") {
        current.range ??= { line: Number(line[1]) }
        source = true
        continue
      }
      if (
        current.severity === "error" &&
        !/^(?:\s*\)|\("?\.?\.?\/|\[\d|Here is how much)/.test(text)
      ) {
        if (source && !text.trim() && help) flush()
        else if (
          (source && /^\S/.test(text)) ||
          /^(?:See |Type |or enter )/.test(text)
        ) {
          current.hints.push(text)
          help = source
        }
        continue
      }
    }
    flush()
    if (text.includes("(") || text.includes(")")) track(text, stack, resolve)
  }
  flush()
  return reports.finish()
}

export function parseBibtexLog(log: string, context: LogContext): Diagnostic[] {
  const resolve = resolver(context)
  const reports = new Reports()
  let previous = ""
  for (const text of lines(log, 0, reports)) {
    if (reports.full()) break
    const at = /---line (\d+) of file (.+)$/.exec(text)
    if (at)
      reports.add(
        "error",
        // After some messages, BibTeX starts a new line for the place.
        text.slice(0, at.index) || previous,
        resolve(at[2]!),
        Number(at[1])
      )
    else if (text.startsWith("Warning--")) reports.add("warning", text.slice(9))
    else {
      const all = /^(I found no .+)---while reading file (.+)$/.exec(text)
      // Without citations, there is still a bibliography, only an empty one.
      const severity = all?.[1]!.includes("\\citation") ? "warning" : "error"
      if (all) reports.add(severity, all[1]!, resolve(all[2]!))
    }
    previous = text
  }
  return reports.finish()
}

export function parseBiberLog(log: string, context: LogContext): Diagnostic[] {
  const resolve = resolver(context)
  const reports = new Reports()
  for (const text of lines(log, 0, reports)) {
    if (reports.full()) break
    const match = /\b(WARN|ERROR|FATAL) - (.+)/.exec(text)
    if (!match) continue
    const message = match[2]!
    const at = /file ['"]([^'"]+)['"], line (\d+)/i.exec(message)
    reports.add(
      match[1] === "WARN" ? "warning" : "error",
      message,
      at ? resolve(at[1]!) : null,
      Number(at?.[2])
    )
  }
  return reports.finish()
}

export function parseMakeindexLog(
  log: string,
  context: LogContext
): Diagnostic[] {
  const resolve = resolver(context)
  const reports = new Reports()
  let pending: RegExpExecArray | null = null
  for (const text of lines(log, 0, reports)) {
    if (reports.full()) break
    if (pending && text.trimStart().startsWith("-- ")) {
      reports.add(
        pending[1] === "!!" ? "error" : "warning",
        text.trimStart().slice(3),
        resolve(pending[2]!),
        Number(pending[3])
      )
    }
    pending = /^(!!|##) [^(]+\(file = (.+), line = (\d+)\)/.exec(text)
  }
  return reports.finish()
}
