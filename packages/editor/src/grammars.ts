/**
 * The grammars we ship, all from `tm-grammars`. Task C5 generates this file,
 * after checking each licence, and keeps to this form:
 *
 * - One entry for each language. The key is its name in `tm-grammars`, which is
 *   also its language ID in the editor.
 * - `load` imports the grammar with a literal path, so that Vite makes a chunk
 *   of its own for each one.
 * - `embeds` has the languages of this list that the grammar includes directly,
 *   as `embedded` in the index of `tm-grammars` says. They load with it. What
 *   those embed in turn is left out: it is only for code inside code inside a
 *   document, and more than doubles the size.
 *
 * A language that is missing here shows as plain text and breaks nothing. Never
 * add a grammar under the GPL. That excludes gnuplot, which LaTeX embeds.
 */
const list = {
  bibtex: {
    load: () => import("tm-grammars/grammars/bibtex.json"),
    embeds: [],
  },
  c: { load: () => import("tm-grammars/grammars/c.json"), embeds: [] },
  cpp: { load: () => import("tm-grammars/grammars/cpp.json"), embeds: [] },
  css: { load: () => import("tm-grammars/grammars/css.json"), embeds: [] },
  go: { load: () => import("tm-grammars/grammars/go.json"), embeds: [] },
  haskell: {
    load: () => import("tm-grammars/grammars/haskell.json"),
    embeds: [],
  },
  html: {
    load: () => import("tm-grammars/grammars/html.json"),
    embeds: ["javascript", "css"],
  },
  java: { load: () => import("tm-grammars/grammars/java.json"), embeds: [] },
  javascript: {
    load: () => import("tm-grammars/grammars/javascript.json"),
    embeds: [],
  },
  json: { load: () => import("tm-grammars/grammars/json.json"), embeds: [] },
  julia: {
    load: () => import("tm-grammars/grammars/julia.json"),
    embeds: ["cpp", "python", "javascript", "r", "sql"],
  },
  latex: {
    load: () => import("tm-grammars/grammars/latex.json"),
    embeds: [
      "tex",
      "shellscript",
      "css",
      "haskell",
      "html",
      "java",
      "julia",
      "javascript",
      "lua",
      "python",
      "ruby",
      "rust",
      "typescript",
      "xml",
      "yaml",
      "scala",
    ],
  },
  lua: { load: () => import("tm-grammars/grammars/lua.json"), embeds: ["c"] },
  python: {
    load: () => import("tm-grammars/grammars/python.json"),
    embeds: [],
  },
  r: { load: () => import("tm-grammars/grammars/r.json"), embeds: [] },
  ruby: {
    load: () => import("tm-grammars/grammars/ruby.json"),
    embeds: [
      "html",
      "xml",
      "sql",
      "css",
      "cpp",
      "c",
      "javascript",
      "shellscript",
      "lua",
      "yaml",
    ],
  },
  rust: { load: () => import("tm-grammars/grammars/rust.json"), embeds: [] },
  scala: { load: () => import("tm-grammars/grammars/scala.json"), embeds: [] },
  shellscript: {
    load: () => import("tm-grammars/grammars/shellscript.json"),
    embeds: [],
  },
  sql: { load: () => import("tm-grammars/grammars/sql.json"), embeds: [] },
  tex: { load: () => import("tm-grammars/grammars/tex.json"), embeds: ["r"] },
  typescript: {
    load: () => import("tm-grammars/grammars/typescript.json"),
    embeds: [],
  },
  typst: {
    load: () => import("tm-grammars/grammars/typst.json"),
    // It names 57 languages. These are the ones we ship.
    embeds: [
      "bibtex",
      "c",
      "cpp",
      "css",
      "go",
      "html",
      "java",
      "javascript",
      "json",
      "julia",
      "latex",
      "lua",
      "python",
      "r",
      "ruby",
      "rust",
      "scala",
      "shellscript",
      "sql",
      "typescript",
      "xml",
      "yaml",
    ],
  },
  xml: {
    load: () => import("tm-grammars/grammars/xml.json"),
    embeds: ["java"],
  },
  yaml: { load: () => import("tm-grammars/grammars/yaml.json"), embeds: [] },
} satisfies Record<string, GrammarEntry>

export type GrammarName = keyof typeof list

export interface GrammarEntry {
  load: () => Promise<{ default: unknown }>
  embeds: readonly string[]
}

export const grammars: Readonly<Record<GrammarName, GrammarEntry>> = list
