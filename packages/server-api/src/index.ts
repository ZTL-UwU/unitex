/**
 * What the server and the apps agree on. Apps never import `apps/server`.
 *
 * - `roles.ts`: what each role may do. The only place that decides it.
 * - `routes.ts`: every route with its permission, request and answer.
 * - `errors.ts`: how a request fails.
 * - `app-sign-in.ts`: signing in to the desktop app through a browser.
 * - `match-route.ts`: finds the route of a request, to pass it on.
 * - `client.ts`: calls the routes with `fetch`.
 * - `send-file.ts`: uploads a file, through the server or past it.
 * - `sync.ts`: the WebSocket for editing together.
 */
export * from "./app-sign-in.ts"
export * from "./client.ts"
export * from "./errors.ts"
export * from "./history.ts"
export * from "./match-route.ts"
export * from "./roles.ts"
export * from "./routes.ts"
export * from "./send-file.ts"
export * from "./sync.ts"
