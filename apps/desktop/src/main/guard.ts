import { app, type Session } from "electron"

import { isOurPage } from "./address.ts"

/** Everything else, such as the camera, the app never needs. */
const allowed = new Set([
  "clipboard-sanitized-write",
  // Without it, Chromium may delete projects when the disk is nearly full.
  "persistent-storage",
])

export function denyPermissions(session: Session): void {
  session.setPermissionRequestHandler((_, permission, answer) =>
    answer(allowed.has(permission))
  )
  session.setPermissionCheckHandler((_, permission) => allowed.has(permission))
}

/**
 * Leaves the page no way to a network. Its policy stops every request but not
 * WebRTC, which a script could use to send projects away. So everything has to
 * go through a proxy that cannot exist, also what goes to this computer.
 */
export function denyNetwork(session: Session): void {
  void session.setProxy({
    proxyRules: "127.0.0.1:0",
    proxyBypassRules: "<-loopback>",
  })
  app.on("web-contents-created", (_, contents) =>
    // It would not ask the proxy.
    contents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp")
  )
}

/** Keeps every window on the app's own page. Links go to `openLink`. */
export function denyNavigation(openLink: (url: string) => void): void {
  app.on("web-contents-created", (_, contents) => {
    contents.on("will-frame-navigate", (event) => {
      // Reloading is a navigation too.
      const isReload = event.isMainFrame && isOurPage(originOf(event.url))
      if (!isReload) event.preventDefault()
    })
    contents.on("will-redirect", (event) => event.preventDefault())
    contents.on("will-attach-webview", (event) => event.preventDefault())
    contents.setWindowOpenHandler(({ url }) => {
      openLink(url)
      return { action: "deny" }
    })
  })
}

/** Node knows no origin for our scheme. */
function originOf(url: string): string {
  const { protocol, host } = new URL(url)
  return `${protocol}//${host}`
}
