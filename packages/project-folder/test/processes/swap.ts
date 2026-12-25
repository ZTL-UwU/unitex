/**
 * An enemy on the same computer: exchanges a folder and a file in the project
 * for links as fast as it can, until the file `stop` appears. Prints how often.
 */
import {
  existsSync,
  linkSync,
  renameSync,
  symlinkSync,
  unlinkSync,
} from "node:fs"
import path from "node:path"

const [folder, outside, stop] = process.argv.slice(2) as [
  string,
  string,
  string,
]
const inner = path.join(folder, "fig")
const away = path.join(folder, "away")
const file = path.join(folder, "main.tex")
const fileAway = path.join(folder, "main-away")

// The other process has these open at times, and on Windows that is an error.
const attempt = (work: () => void) => {
  try {
    work()
    return true
  } catch {
    return false
  }
}

let rounds = 0
while (rounds % 50 !== 0 || !existsSync(stop)) {
  rounds++
  if (attempt(() => renameSync(inner, away))) {
    attempt(() => symlinkSync(outside, inner, "junction"))
    attempt(() => unlinkSync(inner))
    // The app can have made a new folder here.
    for (let lost = 0; !attempt(() => renameSync(away, inner)); lost++) {
      const aside = path.join(folder, `lost-${rounds}-${lost}`)
      attempt(() => renameSync(inner, aside))
    }
  }
  if (rounds % 3 === 0 && attempt(() => renameSync(file, fileAway))) {
    const victim = path.join(outside, "main.tex")
    const link = rounds % 2 === 0 ? symlinkSync : linkSync
    attempt(() => link(victim, file))
    attempt(() => unlinkSync(file))
    attempt(() => renameSync(fileAway, file))
  }
}
console.log(rounds)
