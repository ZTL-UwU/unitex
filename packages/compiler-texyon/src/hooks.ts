import type { EngineDiagnostic } from "./engine.ts"

/**
 * Put before the first line of the main file. The engine keeps the files that
 * TeX writes to itself, so LaTeX has to say what is in them. A message with a
 * package's name comes back as a diagnostic of that source.
 *
 * - `read` and `wrote`: a checksum of each `.aux` file, as it was at
 *   `\begin{document}` and as it is at the end. Once they are the same, another
 *   pass would change nothing.
 * - `cite`, `style` and `data`: what BibTeX would find in the `.aux` files.
 * - `bib`: a line of a database that is not in the project. REVTeX and
 *   `filecontents` write some, and others come with TeX Live.
 *
 * LaTeX reads the `.aux` files again at the end, those of `\include` with
 * `\@input`.
 */
export const hooksFor = (files: Iterable<string>): string =>
  hooks.replace("OWN", () => ownDatabases(files).join(","))

/** Without those whose names would mean something to TeX. */
const ownDatabases = (files: Iterable<string>) =>
  Array.from(files)
    .flatMap((path) => /^([\w ./+:-]+)\.bib$/.exec(path)?.[1] ?? [])
    .sort()

const hooks = [
  String.raw`\makeatletter`,
  String.raw`\def\unitex@say#1{\typeout{Package unitex Info: #1|unitex}}`,
  // \jobname has quotes around it if it contains a space.
  String.raw`\def\unitex@bare#1"#2"#3"#4\@nil{#1#2#3}`,
  String.raw`\def\unitex@sum#1#2{\unitex@say{#1 `,
  String.raw`\mdfivesum file{\expandafter\unitex@bare#2"""\@nil} #2}}`,
  String.raw`\def\unitex@spy#1{\let\unitex@input\@input`,
  String.raw`\def\@input##1{\unitex@sum{#1}{##1}\unitex@input{##1}}}`,
  String.raw`\AddToHook{begindocument/before}{\unitex@spy{read}}`,
  String.raw`\AddToHook{begindocument}{\let\@input\unitex@input}`,
  String.raw`\AddToHook{enddocument/afterlastpage}{\unitex@spy{wrote}`,
  String.raw`\def\citation#1{\unitex@say{cite #1}}`,
  String.raw`\def\bibstyle#1{\unitex@say{style #1}}`,
  String.raw`\def\bibdata#1{\unitex@say{data #1}`,
  // REVTeX leaves its own open, and then the end is missing.
  String.raw`\ifdefined\@bibdataout\immediate\closeout\@bibdataout\fi`,
  String.raw`\@for\unitex@name:=#1\do{\unitex@database}}}`,
  // Not a huge one, because this happens in every pass.
  String.raw`\edef\unitex@own{,\detokenize{OWN},}`,
  String.raw`\def\unitex@database{\edef\unitex@next{\noexpand\in@`,
  String.raw`{,\detokenize\expandafter{\unitex@name},}{\unitex@own}}\unitex@next`,
  String.raw`\ifin@\else\ifnum0\filesize{\unitex@name.bib}<100000 `,
  String.raw`\openin\@inputcheck="\unitex@name.bib"\relax`,
  String.raw`\count@\z@\begingroup\endlinechar\m@ne\unitex@lines\endgroup`,
  String.raw`\closein\@inputcheck\fi\fi}`,
  String.raw`\def\unitex@lines{\ifeof\@inputcheck\else`,
  String.raw`\readline\@inputcheck to\unitex@line\advance\count@\@ne`,
  String.raw`\unitex@say{bib \the\count@\space\unitex@name/\unitex@line}`,
  String.raw`\expandafter\unitex@lines\fi}`,
  String.raw`\AddToHook{enddocument/afteraux}{\unitex@sum{wrote}{\jobname.aux}}`,
  String.raw`\makeatother `,
].join("")

/** Ends each message, because TeX breaks long lines in the log. */
const end = "|unitex"

export function withoutHooks(log: readonly string[]): string[] {
  let isOurs = false
  let message = ""
  return log.filter((line) => {
    if (!isOurs && !line.startsWith("Package unitex Info: ")) return true
    message = isOurs ? message + line : line
    isOurs = !message.endsWith(end)
    return false
  })
}

export const isFromHooks = ({ source }: EngineDiagnostic) => source === "unitex"

export interface HookReport {
  /** Whether another pass would change nothing. */
  settled: boolean
  /** Identifies the `.aux` files as they are now. */
  state: string
  /** Null if the document does not use BibTeX. */
  bibliography: BibliographyRequest | null
}

export interface BibliographyRequest {
  citations: string[]
  style: string
  /** Names of `.bib` files, without the ending. */
  data: string[]
  /** The text of those that are not in the project, if TeX can read them. */
  elsewhere: Record<string, string>
}

/** Null if TeX did not get to the end of the document. */
export function readHooks(
  diagnostics: readonly EngineDiagnostic[]
): HookReport | null {
  const sums = { read: new Map<string, string>(), wrote: new Map() }
  const citations = new Set<string>()
  let style: string | null = null
  let data: string[] | null = null
  const elsewhere: Record<string, string> = {}
  for (const { message: whole } of diagnostics.filter(isFromHooks)) {
    const message = whole.slice(0, -end.length)
    const [kind, value, rest] = splitTwice(message)
    if (kind === "read" || kind === "wrote") sums[kind].set(rest, value)
    else if (kind === "cite") citations.add(message.slice(5))
    else if (kind === "style") style = message.slice(6)
    else if (kind === "data") data = message.slice(5).split(",")
    else if (kind === "bib") {
      const name = data?.find((name) => rest.startsWith(`${name}/`))
      if (name === undefined) continue
      const line = rest.slice(name.length + 1)
      elsewhere[name] = `${elsewhere[name] ?? ""}${line}\n`
    }
  }
  if (sums.wrote.size === 0) return null
  const state = JSON.stringify([...sums.wrote].sort())
  return {
    settled: state === JSON.stringify([...sums.read].sort()),
    state,
    bibliography:
      style !== null && data
        ? { citations: [...citations], style, data, elsewhere }
        : null,
  }
}

/** The checksum of a missing file is empty, so `split` would not do. */
function splitTwice(message: string): [string, string, string] {
  const first = message.indexOf(" ")
  const second = message.indexOf(" ", first + 1)
  return [
    message.slice(0, first),
    message.slice(first + 1, second),
    message.slice(second + 1),
  ]
}
