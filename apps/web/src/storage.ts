import { openIndexedDbStorage } from "@unitex/workspace/indexeddb"

/** Development only: projects of users belong on the server. See B2. */
export const storage = openIndexedDbStorage()

/**
 * Asks the browser not to delete projects when space gets short. It can say no
 * without asking anyone.
 */
export function askToKeep() {
  navigator.storage?.persist?.().catch(console.warn)
}
