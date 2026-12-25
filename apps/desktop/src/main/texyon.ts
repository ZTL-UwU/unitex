import { z } from "zod"

import type { TexyonState } from "../messages.ts"
import { jsonFile } from "./json-file.ts"

/**
 * The address that the app downloads Texyon from. Nobody has decided on one,
 * so it is empty, and as long as it is, the app says nothing about Texyon.
 * Whoever fills it in also has to write the download: see "Licensing" in
 * docs/ARCHITECTURE.md.
 */
export const texyonSource: string = ""

/**
 * Texyon has another licence than the app and is never part of it. So each
 * person decides whether to get it. After a no, only the settings mention it.
 */
export function createTexyonConsent({
  source,
  file,
  ask,
}: {
  source: string
  /** Keeps the answer. */
  file: string
  ask: (host: string) => Promise<"agreed" | "refused">
}) {
  const answer = jsonFile(file, z.enum(["agreed", "refused"]).nullable(), null)
  const state = (): TexyonState =>
    source === "" ? "hidden" : (answer.get() ?? "open")
  return async (offer: boolean): Promise<TexyonState> => {
    if (offer && source !== "" && answer.get() !== "agreed") {
      answer.set(await ask(new URL(source).host))
    }
    return state()
  }
}
