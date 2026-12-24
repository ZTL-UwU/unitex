import { groups, units, type Mode } from "./data/commands.ts"

export interface BuiltinCommand {
  /** Without the backslash, but with its star. */
  name: string
  /** As in the lists: `[note]{key}`. */
  args: string
  mode: Mode
  from: string | undefined
  isCommon: boolean
  about: string
  symbol: string | undefined
  /** Its place in the lists. */
  order: number
}

function read(): BuiltinCommand[] {
  const all: Omit<BuiltinCommand, "order">[] = []
  for (const { from, mode, lines = "", symbols = "" } of groups) {
    for (const line of lines.split("\n")) {
      if (!line) continue
      const [, common, name, args, about] =
        /^(!?)([a-zA-Z]+\*?)((?:[_^]?(?:\[[^\]]*\]|\{(?:[^{}]|\{[^}]*\})*\}|<[^>]*>))*) (.*)$/.exec(
          line
        )!
      all.push({
        name: name!,
        args: args!,
        mode,
        from,
        isCommon: common === "!",
        about: about!,
        symbol: undefined,
      })
    }
    const pairs = symbols.split(/\s+/).filter(Boolean)
    for (let i = 0; i < pairs.length; i += 2) {
      all.push({
        name: pairs[i]!.replace("!", ""),
        args: "",
        mode,
        from,
        isCommon: pairs[i]!.startsWith("!"),
        about: "",
        symbol: pairs[i + 1],
      })
    }
  }
  return all.map((command, order) => ({ ...command, order }))
}

export const builtinCommands = read()

/** The first of several with the same name, as `\text` of different packages. */
export const builtinByName = new Map(
  builtinCommands.toReversed().map((command) => [command.name, command])
)

export const unitCommands: [name: string, symbol: string][] = Array.from(
  units.matchAll(/(\S+) (\S+)/g),
  (match) => [match[1]!, match[2]!]
)
