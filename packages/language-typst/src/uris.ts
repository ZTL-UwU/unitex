import type { ProjectPath } from "@unitex/project-model"

/**
 * Tinymist does not decode `file:` URIs when it runs in a browser, so a space
 * would end up in the path as `%20`. It does decode these.
 */
export const rootUri = "untitled:p"
/** How it calls the same folder in commands. */
export const rootPath = "/untitled/p"

export const uriOf = (path: string): string =>
  `${rootUri}/${path.split("/").map(encodeURIComponent).join("/")}`

/** Null for a file outside the project. */
export function pathOf(uri: string): ProjectPath | null {
  const start = `${rootUri}/`
  return uri.startsWith(start)
    ? (decode(uri.slice(start.length)) as ProjectPath)
    : null
}

/** Where `resolveFn` says that packages are. No project has such a folder. */
export const uriInPackage = (name: string, path: string): string =>
  `untitled:/${encodePath(`:packages/${name}/${path}`)}`

export function packageFileIn(
  uri: string
): { name: string; path: string } | null {
  const match = /^untitled:\/?:packages\/(@[^/]+\/[^/]+)\/(.*)$/s.exec(
    decode(uri)
  )
  return match && { name: match[1]!, path: match[2]! }
}

/** Leaves `:` and `@` alone, as Tinymist does. */
const encodePath = (path: string) =>
  encodeURI(path).replace(/[?#]/g, encodeURIComponent)

function decode(uri: string): string {
  try {
    return decodeURIComponent(uri)
  } catch {
    return uri
  }
}
