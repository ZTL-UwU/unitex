import { API_PREFIX, routes, type Route, type RouteName } from "./routes.ts"

export interface MatchedRoute {
  name: RouteName
  route: Route
  /** Checked. */
  params: Record<string, string>
  /** Written anew from the checked parameters, with `API_PREFIX`. */
  path: string
}

/**
 * Which route a request is for, or null if there is none. For whoever passes
 * requests on and must not let anything else through.
 */
export function matchRoute(method: string, path: string): MatchedRoute | null {
  if (!path.startsWith(`${API_PREFIX}/`)) return null
  const given = path.slice(API_PREFIX.length).split("/")
  // Fixed words win over parameters, as in `/invitations/view`.
  const found = Object.entries(routes as Record<RouteName, Route>)
    .map(([name, route]) => ({
      name: name as RouteName,
      route,
      params: paramsOf(route, method, given),
    }))
    .filter(({ params }) => params !== null)
    .sort((a, b) => a.params!.length - b.params!.length)[0]
  if (!found) return null
  const { name, route } = found
  const params = Object.fromEntries(found.params!)
  const checked = route.params?.safeParse(params)
  if (checked && !checked.success) return null
  const written = route.path.replace(/:(\w+)/g, (_, name: string) =>
    encodeURIComponent(params[name]!)
  )
  return { name, route, params, path: API_PREFIX + written }
}

function paramsOf(
  { method, path }: Route,
  asked: string,
  given: readonly string[]
): [string, string][] | null {
  const words = path.split("/")
  if (method !== asked || words.length !== given.length) return null
  const params: [string, string][] = []
  for (const [i, word] of words.entries()) {
    if (word.startsWith(":")) params.push([word.slice(1), given[i]!])
    else if (word !== given[i]) return null
  }
  return params
}
