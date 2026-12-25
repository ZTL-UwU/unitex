/**
 * What the server and the apps agree on. Apps never import `apps/server`.
 *
 * - `roles.ts`: what each role may do. The only place that decides it.
 * - `routes.ts`: every route with its permission, request and answer.
 * - `errors.ts`: how a request fails.
 * - `client.ts`: calls the routes with `fetch`.
 * - `sync.ts`: the WebSocket for editing together.
 */
export * from "./client.ts"
export * from "./errors.ts"
export * from "./roles.ts"
export * from "./routes.ts"
export * from "./sync.ts"
