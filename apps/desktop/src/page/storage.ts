import { openIndexedDbStorage } from "@unitex/workspace/indexeddb"

/** In the app's data folder, where Chromium keeps it. */
export const storage = openIndexedDbStorage()

// Or Chromium deletes them when the disk is nearly full.
navigator.storage.persist().catch(console.warn)
