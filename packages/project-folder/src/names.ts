import {
  parseProjectPath,
  pathClashKey,
  type ProjectPath,
} from "@unitex/project-model"

/** Why a file of the project is never written to a folder. */
export type SkipReason =
  /** Other programs act on such a file without being asked to open it. */
  | "acts-by-itself"
  /** Programs or the system would take the name for something else. */
  | "misread-name"
  /**
   * An earlier file of the project has this path, or one that many disks take
   * for the same. It is written once the other one is gone.
   */
  | "clash"

/**
 * Types that Windows runs, loads or looks into. A command without a path runs
 * `pdflatex.bat` in the working folder before the real `pdflatex`. Explorer
 * follows a `.url` or `.library-ms` to another computer as soon as it shows the
 * folder, and signs in there. Older KDE versions ran commands in `.desktop`.
 */
const activeTypes = new Set(
  (
    "exe com bat cmd pif scr dll cpl msi msc hta vbs vbe jse wsf wsh " +
    "ps1 psm1 psd1 lnk url scf inf reg library-ms searchconnector-ms " +
    "search-ms desktop"
  ).split(" ")
)

/**
 * - `desktop.ini`: Explorer reads it when it shows the folder.
 * - `latexmkrc`: latexmk runs it as Perl, also without a dot at the start.
 * - `texmf.cnf`: can allow TeX to run commands.
 * - `HEAD`: makes a folder a bare Git repository. Its `config` then runs
 *   commands when a shell shows the Git status. Without `HEAD` it is harmless.
 */
const activeNames = new Set(["desktop.ini", "latexmkrc", "texmf.cnf", "head"])

/** Old macOS disks ignore these, so `\u200c.git` is `.git` there. */
const ignoredByHfs = /[\u200c-\u200f\u206a-\u206f\ufeff]/g

/**
 * Null if the file can be written. `parseProjectPath` says what a project can
 * hold. This is stricter, because here other programs see the names.
 */
export function whySkipped(
  path: ProjectPath,
  platform: NodeJS.Platform = process.platform
): SkipReason | null {
  // The type is only a promise, and does not survive a message.
  const parsed = parseProjectPath(path)
  if (!parsed.ok || parsed.path !== path) return "misread-name"

  const names = pathClashKey(path).replace(ignoredByHfs, "").split("/")
  for (const name of names) {
    // `.latexmkrc`, `.vscode`, `.envrc`, `.git`: almost every program keeps its
    // settings in such files. Our own temporary files start with a dot too.
    if (name.startsWith(".")) return "acts-by-itself"
    // `rm *` or `latexmk -cd` in this folder would read it as an option.
    if (name.startsWith("-")) return "misread-name"
    // Electron's `fs` treats these as folders.
    if (name.endsWith(".asar")) return "misread-name"
  }
  const name = names.at(-1)!
  // A name without a dot has no type.
  const type = name.slice(name.lastIndexOf(".") + 1 || name.length)
  if (activeNames.has(name) || activeTypes.has(type)) return "acts-by-itself"

  if (platform === "win32") {
    // Runs like `pdflatex.bat`, but only in the working folder, the root.
    // Elsewhere it can be a listing in the document.
    if (names.length === 1 && type === "js") return "acts-by-itself"
    // `GIT~1` is another name for `.git`, and `LATEXM~1` for `.latexmkrc`.
    if (names.some((part) => /^[^.]{1,6}~\d/.test(part))) return "misread-name"
    // The command prompt replaces `%PATH%`, also between quotes.
    if (/%.*%/.test(path)) return "misread-name"
  }
  return null
}
