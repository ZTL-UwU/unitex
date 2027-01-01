import { fontTable } from "./font-table.ts"
import { sha256 } from "../sha256.ts"
import { fontQuery, languageSetup, setsLigature } from "./packages.ts"
import packages from "./packages.json" with { type: "json" }
import cjk from "./cjk.json" with { type: "json" }
import review from "./review.json" with { type: "json" }

interface Frame {
  source: string
  line: number
  defined: number
  file: boolean
  tail: boolean
}

export interface LuaChunk {
  kind: string
  name: string
  callers: readonly Frame[]
  bytes: Uint8Array
  binary: boolean
}

export interface Refusal {
  kind: string
  name: string
  text: string
}

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
const encoder = new TextEncoder()
const files: Readonly<Record<string, string>> = {
  ...review.files,
  ...cjk.files,
  ...packages.files,
}
const fixed = new Set([
  ...review.direct,
  ...review.plots,
  ...cjk.direct,
  ...packages.direct,
  ...Object.values(packages.modules).map((m) => m.load),
])
// These loads can change the language IDs or punctuation attribute
// after the shipout callback. Invalidate even on a cache hit.
const languageWrites = new Set([
  ...Object.entries(packages.files)
    .filter(([path]) => path.includes("/polyglossia/"))
    .map(([, hash]) => "file " + hash),
])
const loader = "@/texmf-dist/tex/luatex/luaotfload/"
const libraries = "@/texmf-dist/tex/luatex/lualibs/"

function site(
  frame: Frame | undefined,
  source: string,
  line: number,
  defined: number
) {
  return (
    frame?.file &&
    frame.source === source &&
    frame.defined === defined &&
    frame.line === line
  )
}

function generated({ callers, bytes, binary }: LuaChunk, hash: () => string) {
  const [a, b] = callers
  if (!a) return false
  if (site(a, loader + "fontloader-basics-gen.lua", 361, 353))
    return (
      !binary &&
      !a.tail &&
      site(b, loader + "fontloader-basics-gen.lua", 344, 336) &&
      fontTable(bytes, true)
    )
  if (!site(a, libraries + "lualibs-basic-merged.lua", 30, 28)) return false
  if (
    !binary &&
    !a.tail &&
    site(b, "@/texmf-dist/tex/luatex/luatexja/ltj-base.lua", 278, 274)
  )
    return fontTable(bytes, false)
  if (a.tail) return binary && !b && review.dumped.includes(hash())
  if (binary) return review.unicode.includes(hash())
  if (
    site(b, libraries + "lualibs-extended-merged.lua", 532, 530) ||
    site(b, libraries + "lualibs-extended-merged.lua", 534, 530)
  )
    return review.formatters.includes(hash())
  if (site(b, loader + "luaotfload-database.lua", 541, 531)) {
    // The fixed TeX Live database is read in every job.
    return review.database.includes(hash()) || fontTable(bytes, false)
  }
  return (
    site(b, loader + "luaotfload-database.lua", 3550, 3515) &&
    fontTable(bytes, false)
  )
}

// A quoted operand cannot close early or swallow its closing quote.
// No expressions, comments, long strings or whitespace escapes.
const literal = String.raw`"(?:[^"\\\r\n\0]|\\["'\\abfnrtv0-9])*"`
const conversions = new RegExp(
  String.raw`^oberdiek\.pdftexcmds\.(?:escapestring\(${literal}\)|strcmp\(${literal},${literal}\)|escapehex\(${literal}, "byte"\)|toks="pdftexcmds@toks"oberdiek\.pdftexcmds\.unescapehex\("[A-F0-9]*", "byte", 0\))$`
)
const modified =
  /^oberdiek\.pdftexcmds\.filemoddate\("(?:[a-zA-Z0-9_.-]+\.svg|images\/[a-zA-Z0-9_.-]+\.pdf)"\)$/
// The reviewed math families use three size slots. The assigned font
// number depends on which other fonts have already been requested.
// The stack observer compares the slot that it writes.
const stackFont =
  /^luatexja\.stack\.set_stack_font\(luatexja\.stack_table_index\.MJ(?:T|SS?), \(\d{1,2}\), \d{1,5}\)$/
const familyLookup =
  /^luatexja\.jfont\.search_(?:kfam|ffam_declared|ffam_fd)\(\)$/
const listingQuery =
  /^luatexja\.ext_get_parameter_binary\('(?:chartorange|jacharrange|postbreakpenalty|prebreakpenalty)', \(\d{1,7}\)\)$/
const plotTable = /^pgfplots\.LOAD_TIME_CATCODETABLE = \d{1,3}$/
const directions = new Set([
  "luatexja.direction.set_list_direction(4, 'yoko')",
  "luatexja.direction.set_list_direction(1, 'dtou')",
  "luatexja.direction.set_list_direction(3, 'tate')",
  "luatexja.direction.set_list_direction(11, 'utod')",
])
const point =
  /^pgfplots\.texSurveyPoint\("[-0-9.Ye+\]]*","[-0-9.Ye+\]]*","",""\)$/

function approved(c: LuaChunk, main: string, hash: () => string) {
  switch (c.kind) {
    case "file":
      return Object.hasOwn(files, c.name) && files[c.name] === hash()
    case "buffer":
      return review.buffer.includes(hash())
    case "register":
      return c.binary && review.register.includes(hash())
    case "string":
      return generated(c, hash)
    case "direct": {
      if (c.binary || c.bytes.length > 65536) return false
      const code = utf8.decode(c.bytes)
      // These commands leave only TeX state or observed Lua tables.
      if (
        conversions.test(code) ||
        code === "tex.globaldefs=0" ||
        code === "luatexja.direction.lastbox_hook()" ||
        directions.has(code) ||
        listingQuery.test(code) ||
        stackFont.test(code) ||
        familyLookup.test(code) ||
        fontQuery(code, hash)
      )
        return "observed"
      return (
        code === main ||
        setsLigature(code) ||
        languageSetup(code) ||
        point.test(code) ||
        plotTable.test(code) ||
        code === "luatexja.listings.insert_cb()" ||
        code === "luatexja.listings.remove_cb()" ||
        (modified.test(code) && !code.includes("..")) ||
        fixed.has(hash())
      )
    }
    default:
      return false
  }
}

/** The digest covers the sequence of stateful loads, including plot
 * construction. It is also where a package's own state check can join. */
export interface LuaState {
  readonly digest: string
  readonly vlna?: boolean
  readonly scope?: "global" | "local"
  /** Missing until shipout, or after a write later in the same command. */
  readonly tables?: string
  readonly refused?: Refusal
}
export class LuaPolicy {
  state: LuaState = { digest: "" }
  readonly #main: string
  readonly #cache = new Map<string, string>()
  constructor(main: string) {
    this.#main =
      "tex.sprint(-2,string.char(" + encoder.encode(main).join(",") + "))"
  }
  /** The ordered history, observed tables and last assignment all travel
   * with the checkpoint. An absent assignment differs from an empty one. */
  get boundary() {
    const { digest, tables, scope } = this.state
    return tables && digest + tables + (scope ?? "")
  }
  trust = (chunk: LuaChunk): boolean => {
    if (this.state.refused) return false
    const { kind, name, bytes } = chunk
    try {
      if (
        kind === "string" &&
        !chunk.binary &&
        site(
          chunk.callers[0],
          libraries + "lualibs-basic-merged.lua",
          30,
          28
        ) &&
        site(chunk.callers[1], "@/unitex/states.lua", 10, 9)
      ) {
        const message = utf8.decode(bytes)
        if (!/^--(?:dirty|[a-f0-9]{64})$/.test(message))
          return this.#refuse(chunk)
        this.state = {
          ...this.state,
          tables: message === "--dirty" ? undefined : message.slice(2),
        }
        return true
      }
      const key =
        kind === "direct" && !chunk.binary && bytes.length <= 1024
          ? utf8.decode(bytes)
          : undefined
      // These are the only reviewed writers of luatexja.isglobal. Handle
      // assignments even on cache hits and after restoring an older scope.
      if (
        key === "luatexja.isglobal='global'" ||
        key === "luatexja.isglobal=''"
      ) {
        const scope = key === "luatexja.isglobal=''" ? "local" : "global"
        if (scope !== this.state.scope) this.state = { ...this.state, scope }
        return true
      }
      let id = key === undefined ? undefined : this.#cache.get(key)
      if (id === undefined) {
        let digest: string | undefined
        const hash = () => (digest ??= sha256(bytes))
        const ok = approved(chunk, this.#main, hash)
        if (!ok) return this.#refuse(chunk)
        id =
          ok === "observed"
            ? ""
            : kind + " " + (typeof ok === "string" ? ok : hash())
        if (key !== undefined) {
          if (this.#cache.size >= 4096) this.#cache.clear()
          this.#cache.set(key, id)
        }
      }
      // Requiring LuaVlna twice would reuse the closure but assign a
      // second random attribute without registering a fresh observer.
      if (id === "direct " + packages.modules.luavlna.load) {
        if (this.state.vlna) return this.#refuse(chunk)
        this.state = { ...this.state, vlna: true }
      }
      if (id)
        this.state = {
          ...this.state,
          digest: sha256(encoder.encode(this.state.digest + id)),
          tables:
            languageWrites.has(id) || key?.startsWith("token.set_char(")
              ? undefined
              : this.state.tables,
        }
      return true
    } catch {
      return this.#refuse({ kind, name, bytes })
    }
  }
  #refuse({ kind, name, bytes }: Pick<LuaChunk, "kind" | "name" | "bytes">) {
    const text = new TextDecoder().decode(bytes.subarray(0, 120))
    this.state = {
      ...this.state,
      refused: { kind, name: name.slice(0, 120), text },
    }
    return false
  }
}
