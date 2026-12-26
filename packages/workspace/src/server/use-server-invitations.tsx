import {
  InviteToServerDialog,
  useDialog,
  type OpenInvitation,
} from "@unitex/app-ui"
import { useState } from "react"

import type { ServerConnection } from "./connection.ts"
import { invitationLink, useRequests } from "./requests.ts"

type Server = Pick<ServerConnection, "client" | "origin">

/** For administrators: lets people create accounts, without a project. */
export function useServerInvitations() {
  const { open, about: server, show, close } = useDialog<Server>()
  const [invitations, setInvitations] = useState<OpenInvitation[]>([])
  const [link, setLink] = useState<string | null>(null)
  const requests = useRequests()

  const load = async ({ client }: Server) => {
    const listed = await client.listServerInvitations()
    setInvitations(
      listed.map(({ id, createdAt, expiresAt }) => ({
        id,
        role: null,
        createdAt: new Date(createdAt),
        expiresAt: expiresAt === null ? null : new Date(expiresAt),
      }))
    )
  }

  return {
    async show(server: Server) {
      setLink(null)
      setInvitations([])
      // First, so that the dialog does not grow after it is there.
      await requests.run(() => load(server))
      show(server)
    },
    dialog: (
      <InviteToServerDialog
        open={open}
        invitations={invitations}
        problem={requests.problem}
        link={link}
        isBusy={requests.isBusy}
        onInvite={(days) =>
          void requests.run(async () => {
            const { client, origin } = server!
            const { token } = await client.createServerInvitation({
              body: { days },
            })
            setLink(invitationLink(origin, token))
            await load(server!)
          })
        }
        onRevoke={({ id }) =>
          void requests.run(async () => {
            const { client } = server!
            await client.revokeServerInvitation({ params: { invitation: id } })
            // It may be the one that is still shown.
            setLink(null)
            await load(server!)
          })
        }
        onClose={() => {
          close()
          setLink(null)
        }}
      />
    ),
  }
}
