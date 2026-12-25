import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import type { z } from "zod"

/**
 * A small file in the app's data, where the page cannot reach it. What cannot
 * be read counts as `empty`, so `empty` must be the answer that allows nothing.
 * A damaged file is kept under another name.
 */
export function jsonFile<T>(file: string, schema: z.ZodType<T>, empty: T) {
  let value = empty
  let isRead = false
  try {
    const content = readFileSync(file, "utf8")
    try {
      value = schema.parse(JSON.parse(content))
      isRead = true
    } catch (error) {
      console.warn(error)
      renameSync(file, `${file}.damaged`)
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") isRead = true
    else console.warn(error)
  }
  return {
    /**
     * False if there is a file that could not be read. Then nothing may be
     * deleted because `get` does not name it.
     */
    isRead,
    get: () => value,
    /** Throws if it cannot be stored. It holds until the app ends all the same. */
    set(next: T): void {
      value = next
      mkdirSync(dirname(file), { recursive: true })
      // The app may end in between.
      writeFileSync(`${file}.new`, JSON.stringify(next))
      renameSync(`${file}.new`, file)
    },
  }
}
export type JsonFile<T> = ReturnType<typeof jsonFile<T>>
