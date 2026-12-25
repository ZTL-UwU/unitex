import { InviteToServerDialog, type OpenInvitation } from "@unitex/app-ui"
import type { Client } from "@unitex/server-api"
import { useState } from "react"

import { invitationLink, useRequests } from "./requests.ts"

/** For administrators: lets people create accounts, without a project. */
export function useServerInvitations(client: Client) {
  const [open, setOpen] = useState(false)
  const [invitations, setInvitations] = useState<OpenInvitation[]>([])
  const [link, setLink] = useState<string | null>(null)
  const requests = useRequests()

  const load = async () => {
    const listed = await client.listServerInvitations()
    setInvitations(
      listed.map(({ id, createdAt, expiresAt }) => ({
        id,
        role: null,
        createdAt: new Date(createdAt),
        expiresAt: new Date(expiresAt),
      }))
    )
  }

  return {
    async show() {
      setLink(null)
      // First, so that the dialog does not grow after it is there.
      await requests.run(load)
      setOpen(true)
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
            const { token } = await client.createServerInvitation({
              body: { days },
            })
            setLink(invitationLink(token))
            await load()
          })
        }
        onRevoke={({ id }) =>
          void requests.run(async () => {
            await client.revokeServerInvitation({ params: { invitation: id } })
            // It may be the one that is still shown.
            setLink(null)
            await load()
          })
        }
        onClose={() => {
          setOpen(false)
          setLink(null)
        }}
      />
    ),
  }
}
