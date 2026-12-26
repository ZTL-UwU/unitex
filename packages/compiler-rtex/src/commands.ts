import type { CommandInfo } from "@unitex/compiler-api"

/** Those of the kernel's ways to define a command that say how it is used. */
const definition =
  /\\(?:(re)?newcommand|providecommand|DeclareRobustCommand|(?:New|Renew|Provide|Declare)(?:Expandable)?DocumentCommand|DeclareMathOperator|[gex]?def|let)\s*\*?\s*\{?\s*\\([A-Za-z]+\*?)\s*\}?\s*(\[\s*\d\s*\](\s*\[)?|\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\}|(?:#\d)*)/g

/** The commands that a file defines. Later ones replace earlier ones. */
export function commandsIn(source: string, found: Map<string, CommandInfo>) {
  const text = source.replace(/(?<!\\)%.*/g, "")
  for (const [all, , name, rest = "", optional] of text.matchAll(definition)) {
    const isDocument = all.includes("DocumentCommand")
    const args = isDocument
      ? argumentsOf(rest)
      : {
          args: Number(
            /^\[\s*(\d)/.exec(rest)?.[1] ?? rest.match(/#\d/g)?.length ?? 0
          ),
          optionalFirst: optional !== undefined,
        }
    found.set(name!, { name: name!, ...args })
  }
}

/** Such as `{O{red} m}`: capital letters and stars may be left out. */
function argumentsOf(list: string) {
  const types =
    list
      .slice(1, -1)
      .replace(/\{[^{}]*\}/g, "")
      .match(/[a-zA-Z]/g) ?? []
  const shown = types.filter((type) => !"st".includes(type))
  return { args: shown.length, optionalFirst: /^[oOdD]$/.test(shown[0] ?? "") }
}

/** The files of TeX Live that a run has read, by its log. */
export const packagesIn = (log: string): string[] => [
  ...new Set(
    Array.from(
      log.matchAll(/\((\/texmf-dist\/tex\/[^\s()]+\.(?:sty|cls|tex|def))/g),
      ([, path]) => path!
    )
  ),
]
