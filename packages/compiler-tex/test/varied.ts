// Each yield performs one editor transaction, including both files of a
// simultaneous change. Keep physical line positions stable between chains.
import {
  applySameLineReplacement,
  makeMutatedWord,
  type EditSite,
} from "./trial.ts"

export interface Transaction {
  site: EditSite
  other?: EditSite
}

export function* variedChain(
  seq: number,
  sites: readonly EditSite[],
  texts: Map<string, string>,
  rand: (n: number) => number
): Generator<Transaction> {
  const pick = (choices: readonly EditSite[]) => {
    if (!choices.length) throw Error("Not enough distinct input files")
    return choices[rand(choices.length)]!
  }
  const pairs = sites.flatMap((a, i) => {
    const b = sites
      .slice(i + 1)
      .find((b) => b.page > a.page && b.path !== a.path)
    return b ? [{ a, b }] : []
  })
  const nearby = pairs.filter(({ a, b }) => b.page - a.page < 10)
  const candidates = nearby.length ? nearby : pairs
  const { a, b } = candidates[rand(candidates.length)]!
  const end = pick(sites.slice(Math.floor(sites.length * 0.86)))
  const change = (site: EditSite, n: number) =>
    applySameLineReplacement(
      texts,
      site,
      makeMutatedWord(site.originalWord, seq * 11 + n)
    )
  const at = (site: EditSite, f: (line: string) => string) => {
    const rows = texts.get(site.path)!.split("\n")
    rows[site.line - 1] = f(rows[site.line - 1]!)
    texts.set(site.path, rows.join("\n"))
  }
  switch (seq % 5) {
    case 0: {
      const original = texts.get(a.path)!
      at(a, (line) => "% inserted\n" + line)
      yield { site: a }
      change(b, 1)
      yield { site: b }
      texts.set(a.path, original)
      yield { site: a }
      break
    }
    case 1:
      change(b, 2)
      yield { site: b }
      change(a, 3)
      yield { site: a }
      break
    case 2:
      change(a, 4)
      change(b, 5)
      yield { site: a, other: b }
      change(end, 6)
      yield { site: end }
      break
    case 3: {
      const name = "unitexValue" + String.fromCharCode(65 + (seq % 26))
      const original = texts.get(a.path)!
      for (const value of ["A", "B", "A"]) {
        texts.set(a.path, original)
        at(
          a,
          (line) =>
            line.slice(0, a.wordStart) +
            "\\gdef\\" +
            name +
            "{" +
            value +
            "}" +
            line.slice(a.wordStart)
        )
        yield { site: a }
      }
      at(
        b,
        (line) =>
          line.slice(0, b.wordStart) +
          "\\" +
          name +
          "{}" +
          line.slice(b.wordStart)
      )
      yield { site: b }
      break
    }
    case 4:
      change(a, 7)
      yield { site: a }
      at(
        end,
        (line) =>
          line.slice(0, end.wordStart) + "\\par " + line.slice(end.wordStart)
      )
      yield { site: end }
      break
  }
}
