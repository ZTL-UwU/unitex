import { z } from "zod"

import type { LinkRefusal } from "../messages.ts"
import { jsonFile } from "./json-file.ts"
import { parseLink } from "./link.ts"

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
  refused,
}: {
  file: string
  ask: (address: string, site: string) => Promise<boolean>
  open: (address: string) => Promise<void>
  /** Tells the person that nothing opens, and why. */
  refused: (refusal: LinkRefusal) => void
}) {
  const sites = jsonFile(file, z.array(z.string()), [])
  let isBusy = false

  /** Says whether it opened. */
  async function openLink(url: string): Promise<boolean> {
    if (isBusy) return false
    const refuse = (reason: LinkRefusal["reason"]) => {
      refused({ reason, address: url.slice(0, 100) })
      return false
    }
    const link = parseLink(url)
    if (link.kind === "refused") return refuse(link.reason)
    isBusy = true
    try {
      if (link.kind === "website" && !sites.get().includes(link.site)) {
        if (!(await ask(link.address, link.site))) return false
        try {
          sites.set([...sites.get(), link.site])
        } catch (error) {
          // Asking again does no harm.
          console.warn("Could not remember a site:", error)
        }
      }
      await open(link.address)
      return true
    } catch (error) {
      console.warn("Could not open a link:", error)
      return refuse("failed")
    } finally {
      // A double click is one link.
      setTimeout(() => (isBusy = false), 500)
    }
  }

  return {
    openLink,
    /** Those that open without asking. */
    sites: () => sites.get().toSorted(),
    /** Rejects if that could not be stored. */
    forget: (site: string) =>
      sites.set(sites.get().filter((known) => known !== site)),
  }
}
