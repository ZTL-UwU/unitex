/** For one package. */
export const packageLimits = {
  archiveBytes: 32 * 2 ** 20,
  /** After decompression. */
  bytes: 64 * 2 ** 20,
  files: 20_000,
}

/**
 * The archive name of a package from Typst's public registry, such as
 * `cetz-0.3.4.tar.gz` for `@preview/cetz:0.3.4`, or null for anything else. The
 * name becomes part of a URL, so nothing but these characters may pass. Every
 * package in the registry fits (checked on 24 December 2026).
 */
export function archiveName(packageName: string): string | null {
  const match =
    /^@preview\/([a-z0-9]+(?:-[a-z0-9]+)*):(\d{1,6}\.\d{1,6}\.\d{1,6})$/.exec(
      packageName
    )
  if (!match || match[1]!.length > 64) return null
  return `${match[1]}-${match[2]}.tar.gz`
}
