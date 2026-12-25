import { constants, type Stats } from "node:fs"
import { access, readdir, readFile, realpath, stat } from "node:fs/promises"
import { homedir } from "node:os"
import {
  basename,
  delimiter,
  dirname,
  extname,
  isAbsolute,
  join,
  relative,
  sep,
} from "node:path"

const isWindows = process.platform === "win32"

/**
 * What compilers get of the app's environment. Everything else stays out:
 * secrets, because a document can print variables, and what changes how a
 * compiler works, such as `TEXINPUTS`, `TEXMFCNF`, `PERL5OPT` or `TYPST_ROOT`.
 */
const kept = new Set([
  // Where the person's own packages, fonts, caches and settings are.
  ...["HOME", "USER", "LOGNAME", "TEXMFHOME", "TEXMFVAR", "TEXMFCONFIG"],
  ...["XDG_CACHE_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_DATA_DIRS"],
  // The language of file names, the time zone of \today, temporary files.
  ...["LANG", "LC_ALL", "LC_CTYPE", "TZ", "TMPDIR"],
  // The same on Windows, where programs do not start without some of them.
  ...["USERPROFILE", "USERNAME", "HOMEDRIVE", "HOMEPATH", "APPDATA"],
  ...["LOCALAPPDATA", "PROGRAMDATA", "PROGRAMFILES", "COMMONPROGRAMFILES"],
  ...["SYSTEMROOT", "SYSTEMDRIVE", "WINDIR", "COMSPEC", "TEMP", "TMP"],
])

/** For downloading packages. TeX does not get them: they can hold passwords. */
const proxies = new Set(["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY"])

/**
 * How long TeX's messages are before it breaks them. Its own 79 cuts file names
 * in two, and then a line that ends there by chance looks the same. MiKTeX keeps
 * to its own.
 */
export const maxPrintLine = 10_000

export interface EnvironmentOptions {
  language: "latex" | "typst"
  shellEscape: boolean
  /** For `PATH`. */
  folders: string[]
  texFolders?: TexFolders
}

/** Where TeX looks for its files, and where a document may write. */
export interface TexFolders {
  /** From `readTexSettings`. */
  settings: Record<string, string>
  /** A folder of ours. */
  writable: string
}

export function buildEnvironment(options: EnvironmentOptions) {
  const { language, shellEscape, folders, texFolders } = options
  const env: Record<string, string> = {}
  for (const [name, value] of Object.entries(process.env)) {
    const key = name.toUpperCase()
    if (value === undefined) continue
    if (kept.has(key) || (language === "typst" && proxies.has(key))) {
      env[name] = value
    }
  }
  env.PATH = folders.join(delimiter)
  // Windows looks for programs in the current folder first, unless this is set.
  if (isWindows) env.NoDefaultCurrentDirectoryInExePath = "1"
  if (language === "latex") {
    // Write only in the working folder and the output folder.
    env.openout_any = "p"
    // Formats come only from TeX's own folders.
    env.TEXFORMATS = "$TEXMF/web2c/{$engine,}"
    env.MFBASES = env.TEXFORMATS
    env.max_print_line = String(maxPrintLine)
    if (!shellEscape) env.shell_escape = "f"
    if (texFolders) {
      const { settings, writable } = texFolders
      Object.assign(env, settings)
      // Caches that exist are read. What is new goes to the last folder.
      const caches = [settings.TEXMFCACHE, writable].filter(Boolean)
      env.TEXMFCACHE = caches.join(delimiter)
      env.TEXMFVAR = writable
      env.TEXMFSYSVAR = writable
    }
  }
  return env
}

/**
 * TeX keeps fonts and caches in `TEXMFVAR` and `TEXMFSYSVAR`. A build gets a
 * folder of its own under these names, so that it changes nothing of the
 * person's. The settings that refer to the real ones are spelled out.
 */
const texSettings = [
  ...["TEXMF", "TEXMFDBS", "SYSTEXMF", "TEXMFCACHE"],
  ...["XE_FONTCONFIG_PATH", "XE_FC_CACHEDIR"],
]

/** For `kpsewhich`. */
export const texSettingsArgument = `--expand-var=${texSettings
  .map((name) => `$${name}`)
  .join("\n")}`

/** Null if this is not TeX Live, which alone has these settings. */
export function readTexSettings(
  printed: string
): Record<string, string> | null {
  const values = printed.trimEnd().split(/\r?\n/)
  const settings: Record<string, string> = {}
  for (const [i, name] of texSettings.entries()) {
    const value = values[i]
    if (value && value !== `$${name}`) settings[name] = value
  }
  return settings.TEXMF ? settings : null
}

/** Whether `path` is `folder` or in it. Both are absolute. */
export function isInside(path: string, folder: string): boolean {
  const way = relative(folder, path)
  return way !== ".." && !way.startsWith(`..${sep}`) && !isAbsolute(way)
}

/** Follows links, also in the part that exists of a path that does not yet. */
export async function realPath(path: string): Promise<string> {
  try {
    return await realpath(path)
  } catch {
    const parent = dirname(path)
    return parent === path ? path : join(await realPath(parent), basename(path))
  }
}

/**
 * The folders to look for programs in: `first`, then those of `PATH`. Leaves
 * out the ones where a project or a build could have put a program: relative
 * ones, which start at the project's folder, and those in `forbidden`.
 */
export async function programFolders(
  first: string[],
  forbidden: string[]
): Promise<string[]> {
  const listed = [
    ...first,
    ...(process.env.PATH ?? "").split(delimiter),
    ...(process.platform === "darwin" ? await macFolders() : []),
  ]
  const folders = new Set<string>()
  for (const folder of listed) {
    if (!isAbsolute(folder) || folder.includes(delimiter)) continue
    const real = await realPath(folder)
    if (!forbidden.some((root) => isInside(real, root))) folders.add(folder)
  }
  return [...folders]
}

/**
 * An app that is started from the Dock only has the system's own folders in its
 * `PATH`. A terminal adds the ones listed in these files, MacTeX's among them.
 */
async function macFolders(): Promise<string[]> {
  const directory = "/etc/paths.d"
  const names = await readdir(directory).catch(() => [])
  const files = ["/etc/paths", ...names.sort().map((n) => join(directory, n))]
  const texts = await Promise.all(
    files.map((file) => readFile(file, "utf8").catch(() => ""))
  )
  return [
    ...texts.flatMap((text) => text.split("\n").map((line) => line.trim())),
    ...["/Library/TeX/texbin", "/opt/homebrew/bin", "/opt/local/bin"],
    ...[join(homedir(), "bin"), join(homedir(), ".cargo/bin")],
  ]
}

/** An absolute path of the program, or null if it is not there. */
export async function findProgram(
  name: string,
  folders: string[],
  forbidden: string[]
): Promise<string | null> {
  // Any other name with a folder in it would start at the current folder.
  const candidates = isAbsolute(name)
    ? [name]
    : /[/\\]/.test(name)
      ? []
      : folders.map((folder) => join(folder, name))
  for (const candidate of candidates.flatMap(withExtension)) {
    if (!(await isProgram(candidate))) continue
    const real = await realPath(candidate)
    if (!forbidden.some((root) => isInside(real, root))) return candidate
  }
  return null
}

/**
 * Batch files are left out, because they only run through `cmd.exe`, which reads
 * commands out of arguments. TeX Live and MiKTeX have an `.exe` for every tool.
 */
function withExtension(path: string): string[] {
  if (!isWindows) return [path]
  const extension = extname(path).toLowerCase()
  if (extension === ".exe" || extension === ".com") return [path]
  if (extension === ".bat" || extension === ".cmd") return []
  return [`${path}.exe`, `${path}.com`]
}

async function isProgram(path: string): Promise<boolean> {
  const info: Stats | null = await stat(path).catch(() => null)
  if (!info?.isFile()) return false
  return access(path, constants.X_OK).then(
    () => true,
    () => false
  )
}
