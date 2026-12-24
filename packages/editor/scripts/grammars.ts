import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { type GrammarInfo, grammars as tmGrammars } from "tm-grammars"

/** The grammars we ship. Keep sorted; LaTeX and Typst embed more than this. */
export const LANGUAGES = [
  "bibtex",
  "c",
  "cpp",
  "css",
  "go",
  "haskell",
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
  "tex",
  "typescript",
  "typst",
  "xml",
  "yaml",
] as const

export const APPROVED_LICENSES = new Set(["MIT", "Apache-2.0", "BSD-3-Clause"])

const FORBIDDEN_LICENSE = /(AGPL|LGPL|GPL|GNU)/i

export interface LicenseException {
  source: string
  license: string
  licenseUrl: string
  text: string
}

/**
 * Grammars with no licence in `tm-grammars`. Checked manually at the pinned
 * source commit; if `tm-grammars` updates the source, the script stops.
 */
export const EXCEPTIONS: Readonly<Record<string, LicenseException>> = {
  yaml: {
    source:
      "https://github.com/textmate/yaml.tmbundle/blob/e54ceae3b719506dba7e481a77cea4a8b576ae46/Syntaxes/YAML.tmLanguage",
    license: "Permissive (TextMate bundle README)",
    licenseUrl:
      "https://github.com/textmate/yaml.tmbundle/blob/e54ceae3b719506dba7e481a77cea4a8b576ae46/README.mdown",
    text: [
      "Permission to copy, use, modify, sell and distribute this",
      'software is granted. This software is provided "as is" without',
      "express or implied warranty, and with no claim as to its",
      "suitability for any purpose.",
    ].join("\n"),
  },
}

export interface NoticeEntry {
  spdx?: string
  licenseUrl?: string
  text: string
}

export interface ResolvedGrammar {
  name: string
  source: string
  license: string
  licenseUrl: string
  licenseText: string
  embeds: string[]
}

export interface PackageNotice {
  name: string
  version: string
  source: string
  license: string
  text: string
}

const normalize = (text: string) => text.replace(/\r\n/g, "\n")

/** Parses `tm-grammars/NOTICE` into a map keyed by grammar file name. */
export function parseNotice(content: string): Map<string, NoticeEntry> {
  const entries = new Map<string, NoticeEntry>()
  const sections = normalize(content)
    .split(/\n={10,}\n/)
    .slice(1)

  for (const section of sections) {
    const split = /\n-{10,}\n/.exec(section)
    if (!split) continue
    const header = section.slice(0, split.index)
    const text = section.slice(split.index + split[0].length).trim()
    const files = (header.match(/^Files:\s*(.+)$/m)?.[1] ?? "")
      .split(",")
      .map((file) => file.trim())
      .filter(Boolean)
    const licenseUrl = header.match(/^License:\s*(.+)$/m)?.[1]?.trim()
    const spdx = header.match(/^SPDX:\s*(.+)$/m)?.[1]?.trim()

    for (const file of files) {
      if (entries.has(file)) {
        throw new Error(`NOTICE lists "${file}" more than once.`)
      }
      entries.set(file, { spdx, licenseUrl, text })
    }
  }
  return entries
}

/** Validates every requested grammar against the index and NOTICE. */
export function resolveGrammars(
  names: readonly string[],
  index: readonly Pick<
    GrammarInfo,
    "name" | "source" | "license" | "licenseUrl" | "embedded"
  >[],
  notices: ReadonlyMap<string, NoticeEntry>,
  exceptions: Readonly<Record<string, LicenseException>> = EXCEPTIONS
): ResolvedGrammar[] {
  const wanted = [...new Set(names)].toSorted()
  const wantedSet = new Set(wanted)
  const byName = new Map(index.map((entry) => [entry.name, entry]))

  return wanted.map((name) => {
    const info = byName.get(name)
    if (!info) {
      throw new Error(`Grammar "${name}" is missing from tm-grammars.`)
    }

    const notice = notices.get(`${name}.json`)
    const indexLicense = info.license?.trim() || undefined
    const noticeLicense = notice?.spdx?.trim() || undefined

    if (indexLicense && !notice) {
      throw new Error(
        `Grammar "${name}" has licence "${indexLicense}" in the index, but no entry in NOTICE.`
      )
    }
    if (!indexLicense && notice) {
      throw new Error(
        `Grammar "${name}" has no licence in the index, but NOTICE lists "${noticeLicense ?? "(none)"}".`
      )
    }
    if (indexLicense && notice && indexLicense !== noticeLicense) {
      throw new Error(
        `Grammar "${name}" contradicts NOTICE: index says "${indexLicense}", NOTICE says "${noticeLicense ?? "(none)"}".`
      )
    }
    if (
      info.licenseUrl &&
      notice?.licenseUrl &&
      info.licenseUrl !== notice.licenseUrl
    ) {
      throw new Error(
        `Grammar "${name}" contradicts NOTICE: index licence URL "${info.licenseUrl}" differs from NOTICE "${notice.licenseUrl}".`
      )
    }

    const embeds = [
      ...new Set(
        (info.embedded ?? []).filter(
          (other) => other !== name && wantedSet.has(other)
        )
      ),
    ].toSorted()

    if (!indexLicense) {
      const exception = exceptions[name]
      if (!exception) {
        throw new Error(`Grammar "${name}" has no licence.`)
      }
      if (info.source !== exception.source) {
        throw new Error(
          `Grammar "${name}" source changed to "${info.source}"; re-verify its licence exception.`
        )
      }
      return {
        name,
        source: info.source,
        license: exception.license,
        licenseUrl: exception.licenseUrl,
        licenseText: exception.text,
        embeds,
      }
    }

    if (FORBIDDEN_LICENSE.test(indexLicense)) {
      throw new Error(
        `Grammar "${name}" has a forbidden licence: "${indexLicense}".`
      )
    }
    if (!APPROVED_LICENSES.has(indexLicense)) {
      throw new Error(
        `Grammar "${name}" has an unapproved licence: "${indexLicense}".`
      )
    }
    if (!notice?.text) {
      throw new Error(`Grammar "${name}" has no licence text in NOTICE.`)
    }

    return {
      name,
      source: info.source,
      license: indexLicense,
      licenseUrl: info.licenseUrl ?? notice.licenseUrl ?? "",
      licenseText: notice.text,
      embeds,
    }
  })
}

/** Formats one `grammars.ts` entry to match Prettier (80-column width). */
function formatEntry({ name, embeds }: ResolvedGrammar): string {
  const loader = `() => import("tm-grammars/grammars/${name}.json")`
  const inlineEmbeds = `[${embeds.map((item) => JSON.stringify(item)).join(", ")}]`
  const singleLine = `  ${name}: { load: ${loader}, embeds: ${inlineEmbeds} },`
  if (singleLine.length <= 80) return singleLine

  const embedsLine = `    embeds: ${inlineEmbeds},`
  const formattedEmbeds =
    embedsLine.length <= 80
      ? embedsLine
      : [
          "    embeds: [",
          ...embeds.map((item) => `      ${JSON.stringify(item)},`),
          "    ],",
        ].join("\n")

  return [`  ${name}: {`, `    load: ${loader},`, formattedEmbeds, "  },"].join(
    "\n"
  )
}

/** Generates the contents of `packages/editor/src/grammars.ts`. */
export function renderGrammarsModule(
  resolved: readonly ResolvedGrammar[]
): string {
  return `/**
 * Generated by \`pnpm --filter @unitex/editor grammars\` from \`tm-grammars\`,
 * after checking each licence. Do not edit by hand.
 *
 * - One entry for each language. The key is its name in \`tm-grammars\`, which is
 *   also its language ID in the editor.
 * - \`load\` imports the grammar with a literal path, so that Vite makes a chunk
 *   of its own for each one.
 * - \`embeds\` has the languages of this list that the grammar includes directly,
 *   as \`embedded\` in the index of \`tm-grammars\` says. They load with it. What
 *   those embed in turn is left out: it is only for code inside code inside a
 *   document, and more than doubles the size.
 *
 * A language that is missing here shows as plain text and breaks nothing. Never
 * add a grammar under the GPL. That excludes gnuplot, which LaTeX embeds.
 */
const list = {
${resolved.map(formatEntry).join("\n")}
} satisfies Record<string, GrammarEntry>

export type GrammarName = keyof typeof list

export interface GrammarEntry {
  load: () => Promise<{ default: unknown }>
  embeds: readonly string[]
}

export const grammars: Readonly<Record<GrammarName, GrammarEntry>> = list
`
}

const RULE = "=".repeat(80)
const SUBRULE = "-".repeat(80)

/** Generates the contents of `packages/editor/THIRD_PARTY_NOTICES.txt`. */
export function renderNotices(
  resolved: readonly ResolvedGrammar[],
  packages: readonly PackageNotice[]
): string {
  const blocks: string[] = [
    [
      "THIRD-PARTY SOFTWARE NOTICES AND INFORMATION",
      "",
      "Generated by `pnpm --filter @unitex/editor grammars`. Do not edit by hand.",
      "",
      "This file lists third-party fonts and syntax grammars shipped by @unitex/editor.",
      "The editor colour themes in src/themes.ts are unitex's own (MIT).",
    ].join("\n"),
  ]

  for (const pkg of packages) {
    blocks.push(
      [
        RULE,
        `Package: ${pkg.name}@${pkg.version}`,
        `Source:  ${pkg.source}`,
        `License: ${pkg.license}`,
        SUBRULE,
        normalize(pkg.text).trim(),
      ].join("\n")
    )
  }

  for (const grammar of resolved) {
    blocks.push(
      [
        RULE,
        `Grammar: ${grammar.name}`,
        `Source:  ${grammar.source}`,
        `License: ${grammar.license}`,
        ...(grammar.licenseUrl ? [`URL:     ${grammar.licenseUrl}`] : []),
        SUBRULE,
        normalize(grammar.licenseText).trim(),
      ].join("\n")
    )
  }

  return `${blocks.join("\n\n")}\n`
}

function readPackageNotice(
  packageJsonUrl: URL,
  licenseUrl: URL
): PackageNotice {
  const pkg = JSON.parse(fs.readFileSync(packageJsonUrl, "utf8")) as {
    name: string
    version: string
    license: string
    homepage?: string
    repository?: string | { url?: string }
  }
  const source =
    pkg.homepage ??
    (typeof pkg.repository === "string"
      ? pkg.repository
      : (pkg.repository?.url ?? ""))
  return {
    name: pkg.name,
    version: pkg.version,
    source,
    license: pkg.license,
    text: fs.readFileSync(licenseUrl, "utf8"),
  }
}

/** Builds both generated files from the installed packages. */
export function buildAll() {
  const tmIndexUrl = import.meta.resolve("tm-grammars")
  const notices = parseNotice(
    fs.readFileSync(new URL("NOTICE", tmIndexUrl), "utf8")
  )
  const resolved = resolveGrammars(LANGUAGES, tmGrammars, notices)

  const packages: PackageNotice[] = [
    readPackageNotice(
      new URL(
        import.meta.resolve("@fontsource-variable/jetbrains-mono/package.json")
      ),
      new URL(
        import.meta.resolve("@fontsource-variable/jetbrains-mono/LICENSE")
      )
    ),
    readPackageNotice(
      new URL("package.json", tmIndexUrl),
      new URL("LICENSE", tmIndexUrl)
    ),
  ]

  return {
    grammarsSource: renderGrammarsModule(resolved),
    noticesText: renderNotices(resolved, packages),
  }
}

const isMain =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isMain) {
  const editorDir = path.resolve(import.meta.dirname, "..")
  const { grammarsSource, noticesText } = buildAll()
  fs.writeFileSync(path.join(editorDir, "src/grammars.ts"), grammarsSource)
  fs.writeFileSync(path.join(editorDir, "THIRD_PARTY_NOTICES.txt"), noticesText)
}
