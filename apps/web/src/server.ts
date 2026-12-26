import {
  accountCopies,
  connectToServer,
  createProjectList,
} from "@unitex/workspace/server"
import type { Site } from "@unitex/workspace/site"

/** Then something keeps the browser here, such as a program that blocks it. */
const LONGEST_LEAVING_MS = 10_000

const connection = connectToServer()
const copies = accountCopies(connection)

/** The unitex server that this page comes from, if one does. */
export const server: Site = {
  connection,
  copies,
  projects: createProjectList(connection, copies),
  pages: {
    signIn: (search) => ({ to: "/sign-in", search: { ...search } }),
    signUp: (search) => ({ to: "/sign-up", search: { ...search } }),
    project: (id) => ({ to: `/server/projects/${id}` }),
  },
  async signInWithProvider({ provider, project, invitation, setupCode }) {
    const search = new URLSearchParams()
    if (project) search.set("project", project)
    if (provider === "google") search.set("provider", provider)
    const { url } = await connection.client.signInWithProvider({
      params: { provider },
      body: {
        returnTo: search.size ? `/sign-in?${search}` : "/sign-in",
        invitation,
        setupCode,
      },
    })
    location.assign(url)
    await new Promise((resolve) => setTimeout(resolve, LONGEST_LEAVING_MS))
    return "cancelled"
  },
}
