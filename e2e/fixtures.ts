import { test as base, expect } from "@playwright/test"

/**
 * Blocks every request that leaves the app's origin, and fails the test if one
 * was attempted. Import `test` from here in all end-to-end tests.
 */
export const test = base.extend<{ sameOriginOnly: void }>({
  sameOriginOnly: [
    async ({ context, baseURL }, use) => {
      const { origin, host } = new URL(baseURL!)
      const outside: string[] = []

      await context.route(
        (url) => /^https?:$/.test(url.protocol) && url.origin !== origin,
        (route) => {
          outside.push(route.request().url())
          return route.abort()
        }
      )
      await context.routeWebSocket(
        (url) => url.host !== host,
        (socket) => {
          outside.push(socket.url())
          return socket.close()
        }
      )

      await use()
      expect(outside, "requests to another origin").toEqual([])
    },
    { auto: true },
  ],
})

export { expect }
