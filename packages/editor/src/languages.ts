import type { languages } from "monaco-editor/editor"

import type { GrammarName } from "./grammars.ts"

export type LanguageId = GrammarName | "plaintext"

/**
 * Extensions by language. `.tex` is LaTeX and never plain TeX, and Monaco and
 * Shiki have no language for the other LaTeX files.
 */
const extensions: Partial<Record<GrammarName, string>> = {
  latex:
    "tex latex ltx sty cls clo def cfg fd dtx ins bbl bbx cbx lbx tikz pgf",
  typst: "typ",
  bibtex: "bib",
  c: "c h",
  cpp: "cpp cc cxx hpp hh",
  css: "css",
  go: "go",
  haskell: "hs",
  html: "html htm",
  java: "java",
  javascript: "js mjs cjs",
  json: "json csl-json",
  julia: "jl",
  lua: "lua",
  python: "py",
  r: "r",
  ruby: "rb",
  rust: "rs",
  scala: "scala",
  shellscript: "sh bash",
  sql: "sql",
  typescript: "ts",
  xml: "xml svg csl",
  yaml: "yaml yml",
}

const byExtension = new Map<string, LanguageId>()
for (const [language, list] of Object.entries(extensions)) {
  for (const extension of list.split(" ")) {
    byExtension.set(extension, language as GrammarName)
  }
}

/** The language of a file, from its name. Unknown ones are plain text. */
export function languageOf(path: string): LanguageId {
  const extension = /[^/]\.([^./]+)$/.exec(path)?.[1]?.toLowerCase()
  return byExtension.get(extension ?? "") ?? "plaintext"
}

/**
 * Whether a file is one that the language services can format. In `.dtx` and
 * `.ins` files, the code is in comments, where each space counts.
 */
export const canFormat = (path: string): boolean =>
  ["latex", "bibtex", "typst"].includes(languageOf(path)) &&
  !/\.(?:dtx|ins)$/i.test(path)

const pairs = (...list: string[]) =>
  list.map((pair) => ({ open: pair[0]!, close: pair[1]! }))

/**
 * What to do with brackets, comments and words. Other languages have none of
 * this and only get their colours.
 *
 * `$` never closes itself. People often put math around text that is already
 * there, and the second `$` would then come out as two. They can select the
 * text and type `$` once instead. In LaTeX, `\{`, `\(` and `\[` close as `{`,
 * `(` and `[` do, so that typing `\}` still ends up right.
 */
export const languageRules: Partial<
  Record<GrammarName, languages.LanguageConfiguration>
> = {
  latex: {
    comments: { lineComment: "%" },
    brackets: [
      ["{", "}"],
      ["[", "]"],
      ["(", ")"],
      ["\\begin", "\\end"],
    ],
    autoClosingPairs: pairs("{}", "[]", "()"),
    surroundingPairs: pairs("{}", "[]", "()", "$$"),
    autoCloseBefore: ";:.,=}])> \n\t$\\&%",
    // `\alpha` is one word with its backslash, and so is `\section*`. In
    // `\alpha_i` the word ends before the index.
    wordPattern: /\\[\p{L}@]+\*?|[\p{L}\p{M}\p{N}@]+/u,
    folding: {
      markers: {
        // Not after a `%`, but `\%` is fine. An environment that ends on the
        // line where it begins is no region.
        start: /^(?:[^%\\]|\\.)*?\\begin\s*\{(?!.*\\end\s*\{)/,
        end: /^(?!.*\\begin\s*\{)(?:[^%\\]|\\.)*?\\end\s*\{/,
      },
    },
  },
  typst: {
    comments: { lineComment: "//", blockComment: ["/*", "*/"] },
    brackets: [
      ["{", "}"],
      ["[", "]"],
      ["(", ")"],
    ],
    autoClosingPairs: [
      ...pairs("{}", "[]", "()"),
      { open: '"', close: '"', notIn: ["string", "comment"] },
    ],
    surroundingPairs: pairs("{}", "[]", "()", "$$", '""', "**", "__", "``"),
    autoCloseBefore: ";:.,=}])> \n\t$",
    // Names can contain hyphens: `first-line-indent`.
    wordPattern: /[\p{L}\p{M}\p{N}_]+(?:-[\p{L}\p{M}\p{N}_]+)*/u,
  },
  bibtex: {
    // BibTeX skips anything outside an entry. `%` is what people write there.
    comments: { lineComment: "%" },
    brackets: [
      ["{", "}"],
      ["(", ")"],
    ],
    // Not `"`, because `{\"o}` is an umlaut.
    autoClosingPairs: pairs("{}", "()"),
    surroundingPairs: pairs("{}", "()", '""'),
    // Keys look like `knuth:1984` and `doe-2020`.
    wordPattern: /@?[\p{L}\p{M}\p{N}_]+(?:[-:.+/][\p{L}\p{M}\p{N}_]+)*/u,
  },
}
