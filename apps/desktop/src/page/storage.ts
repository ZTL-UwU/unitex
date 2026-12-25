import { desktopStorage } from "../storage.ts"
import { desktop } from "./desktop.ts"

/** In a database that the main process keeps. */
export const storage = desktopStorage(desktop)
