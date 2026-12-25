/**
 * The page's own origin. People's projects belong to it, so another one here
 * would open an app without them.
 */
export const scheme = "app"
export const host = "unitex"
const origin = `${scheme}://${host}`

/** Vite's server while developing. Never set in a build: see `dev.ts`. */
declare const __DEV_SERVER__: string | null

export const isDevelopment = __DEV_SERVER__ !== null
export const pageUrl = `${__DEV_SERVER__ ?? origin}/`

/** For `WebFrameMain.origin`, which has no `/` at its end. */
export const isOurPage = (origin: string): boolean => `${origin}/` === pageUrl
