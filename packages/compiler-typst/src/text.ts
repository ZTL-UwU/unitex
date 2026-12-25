/** What the driver itself tells the user. Typst writes everything else. */
import type { ArchiveProblem } from "./messages.ts"
import type { DownloadProblem } from "./downloads.ts"
import type { Gap } from "./glyphs.ts"

export type PackageProblem =
  | ArchiveProblem
  | DownloadProblem
  | "unsupported"
  | "no-packages"
  | "slow"
  | "too-many"

export const packageMessages: Record<PackageProblem, (name: string) => string> =
  {
    "not-found": (name) => `package not found: ${name}`,
    unreachable: (name) =>
      `could not download ${name}. Check your connection and compile again.`,
    slow: (name) => `${name} is still downloading. Compile again in a moment.`,
    damaged: (name) => `the download of ${name} is damaged`,
    "too-large": (name) => `${name} is too large for the browser`,
    "too-many": (name) =>
      `could not load ${name}. This project uses too many packages.`,
    unsupported: (name) =>
      `cannot load ${name}. The browser only has packages from @preview.`,
    "no-packages": (name) =>
      `cannot load ${name}. This app cannot download packages yet.`,
  }

export const cjkMessages = {
  unreachable:
    "Could not download the font for Chinese, Japanese and Korean, so this text may not show. Check your connection and compile again.",
  slow: "The font for Chinese, Japanese and Korean is still downloading, so this text may not show. Compile again in a moment.",
}

export const fontMessages = {
  damaged: (path: string) =>
    `cannot use ${path}. It is damaged, or not a font file.`,
  "too-large": (path: string) =>
    `cannot use ${path}. The fonts of a project can have 64 MiB together.`,
}

export function gapMessage({ kind, char }: Gap): string {
  // A circle for a mark to sit on.
  const shown = /\p{M}/u.test(char) ? `◌${char}` : char
  const code = char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")
  return kind
    ? `No font has “${shown}”, so this text may not show. Add a font file for ${kind} to the project.`
    : `No font has “${shown}” (U+${code}), so this text may not show. Add a font file that has it to the project.`
}
