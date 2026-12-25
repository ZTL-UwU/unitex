import { migrateLocalProjects } from "@unitex/workspace/indexeddb"

import { desktopStorage } from "../storage.ts"
import { desktop } from "./desktop.ts"

/**
 * In a database that the main process keeps. The first use waits until the
 * projects of earlier versions, which kept them in the page, are taken over.
 */
export const storage = desktopStorage(desktop, migrateLocalProjects)
