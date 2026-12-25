import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { z } from "zod"

import { parseLink } from "./link.ts"

const sitesSchema = z.array(z.string())

/**
 * Opens links outside the app. For a website it asks the person first, once
 * for each site, and keeps every yes in `file`. The page cannot reach that.
 *
 * It handles one link at a time and drops the others, so a page cannot pile up
 * questions or windows.
 */
export function createLinkOpener({
  file,
  ask,
  open,
}: {
  file: string
  ask: (address: string, site: string) => Promise<boolean>
  open: (address: string) => Promise<void>
}): (url: string) => Promise<void> {
  const sites = new Set(readSites(file))
  let isBusy = false

  return async (url) => {
    if (isBusy) return
    const link = parseLink(url)
    if (!link) return console.warn("Refused to open", url.slice(0, 200))
    isBusy = true
    try {
      if (link.kind === "website" && !sites.has(link.site)) {
        if (!(await ask(link.address, link.site))) return
        sites.add(link.site)
        saveSites(file, [...sites])
      }
      await open(link.address)
    } catch (error) {
      console.warn("Could not open a link:", error)
    } finally {
      // A double click is one link.
      setTimeout(() => (isBusy = false), 500)
    }
  }
}

function readSites(file: string): string[] {
  try {
    return sitesSchema.parse(JSON.parse(readFileSync(file, "utf8")))
  } catch (error) {
    // Asking again does no harm.
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn(error)
    return []
  }
}

function saveSites(file: string, sites: string[]): void {
  try {
    mkdirSync(dirname(file), { recursive: true })
    // The app may end in between.
    writeFileSync(`${file}.new`, JSON.stringify(sites))
    renameSync(`${file}.new`, file)
  } catch (error) {
    console.warn("Could not remember a site:", error)
  }
}
