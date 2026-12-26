import {
  ConfirmDialog,
  ShareDialog,
  useDialog,
  useText,
  whyRefused,
  type Sharing,
} from "@unitex/app-ui"
import type { ProjectId } from "@unitex/project-model"
import {
  ApiError,
  can,
  type Account,
  type Client,
  type InputOf,
  type Role,
  type Routes,
} from "@unitex/server-api"
import { useState } from "react"

import { invitationLink, useRequests } from "./requests.ts"

export interface ServerProject {
  id: ProjectId
  name: string
  role: Role
  /** Whom to ask, and as whom. */
  access: {
    client: Client
    origin: string
    account: Pick<Account, "id">
  }
}
type InvitedRole = InputOf<Routes["createInvitation"]>["body"]["role"]

/**
 * Sharing, leaving and deleting projects on the server, with the dialogs for
 * it. Everything is loaded before a dialog opens, so that none grows later.
 */
export function useProjectAccess({
  onChange,
  onProblem,
}: {
  /** The list of projects, or the role in one, is another now. */
  onChange: () => void
  /** Says why something did not work while no dialog is open. */
  onProblem: (why: string) => void
}) {
  const text = useText()
  const sharing = useDialog<{ project: ServerProject; loaded: Sharing }>()
  const [link, setLink] = useState<string | null>(null)
  const requests = useRequests()
  const deleting = useDialog<{ project: ServerProject; others: string[] }>()
  const leaving = useDialog<ServerProject>()
  const stuck = useDialog<ServerProject>()

  const load = async (project: ServerProject): Promise<Sharing> => {
    const { client, account } = project.access
    const params = { project: project.id }
    const members = await client.listMembers({ params })
    const own = members.find(({ id }) => id === account.id)
    const invitations =
      own && can(own.role, "manage")
        ? await client.listInvitations({ params })
        : []
    return {
      projectName: project.name,
      members,
      invitations: invitations.map(({ createdAt, expiresAt, ...rest }) => ({
        ...rest,
        createdAt: new Date(createdAt),
        expiresAt: expiresAt === null ? null : new Date(expiresAt),
      })),
    }
  }

  /** For what starts outside of a dialog. */
  const tryTo = async (work: () => Promise<void>) => {
    try {
      await work()
    } catch (error) {
      console.warn("The server did not do it:", error)
      onProblem(whyRefused(error, text))
      onChange()
    }
  }

  const share = (project: ServerProject) =>
    tryTo(async () => {
      const loaded = await load(project)
      requests.clear()
      setLink(null)
      sharing.show({ project, loaded })
    })

  /** Changes something, and shows what the server says afterwards. */
  const change = (
    work: (
      params: { project: ProjectId },
      access: ServerProject["access"]
    ) => Promise<void>
  ) => {
    const { project } = sharing.about!
    void requests.run(async () => {
      try {
        await work({ project: project.id }, project.access)
      } finally {
        // Also after a refusal, which mostly means that others were faster.
        await load(project).then(
          // Someone may have closed the dialog meanwhile.
          (loaded) =>
            sharing.update((about) =>
              about?.project === project ? { project, loaded } : about
            ),
          (error: unknown) => {
            if (!(error instanceof ApiError) || error.code !== "not-found")
              throw error
            sharing.close()
            onProblem(whyRefused(error, text))
          }
        )
        onChange()
      }
    })
  }

  const actions = {
    share: (project: ServerProject) => void share(project),
    remove: (project: ServerProject) =>
      void tryTo(async () => {
        const { members } = await load(project)
        const others = members
          .filter(({ id }) => id !== project.access.account.id)
          .map(({ name }) => name)
        deleting.show({ project, others })
      }),
    leave: (project: ServerProject) =>
      void tryTo(async () => {
        const { members } = await load(project)
        const owners = members.filter(({ role }) => role === "owner")
        const isStuck =
          owners.length === 1 && owners[0]!.id === project.access.account.id
        if (isStuck) stuck.show(project)
        else leaving.show(project)
      }),
  }

  const dialogs = (
    <>
      <ShareDialog
        open={sharing.open}
        sharing={sharing.about?.loaded ?? null}
        ownId={sharing.about?.project.access.account.id ?? ""}
        problem={requests.problem}
        link={link}
        isBusy={requests.isBusy}
        onChangeRole={({ id }, role) =>
          change((params, { client }) =>
            client.changeRole({
              params: { ...params, user: id },
              body: { role },
            })
          )
        }
        onRemove={({ id }, revoke) =>
          change(async (params, { client }) => {
            // First the links, or there is a moment to come back with one.
            for (const invitation of revoke) {
              await client.revokeInvitation({
                params: { ...params, invitation: invitation.id },
              })
            }
            if (revoke.length > 0) setLink(null)
            await client.removeMember({ params: { ...params, user: id } })
          })
        }
        onInvite={(role, days) =>
          change(async (params, { client, origin }) => {
            const { token } = await client.createInvitation({
              params,
              body: { role: role as InvitedRole, days },
            })
            setLink(invitationLink(origin, token))
          })
        }
        onRevoke={({ id }) =>
          change(async (params, { client }) => {
            await client.revokeInvitation({
              params: { ...params, invitation: id },
            })
            // It may be the one that is still shown.
            setLink(null)
          })
        }
        onClose={() => {
          sharing.close()
          setLink(null)
        }}
      />
      <ConfirmDialog
        open={deleting.open}
        destructive
        title={text.deleteProject(deleting.about?.project.name ?? "")}
        detail={text.deleteSharedDetail(deleting.about?.others ?? [])}
        confirm={text.delete}
        onConfirm={() => {
          deleting.close()
          const { project } = deleting.about!
          void tryTo(async () => {
            const { client } = project.access
            await client.deleteProject({ params: { project: project.id } })
            onChange()
          })
        }}
        onClose={deleting.close}
      />
      <ConfirmDialog
        open={leaving.open}
        destructive
        title={text.leaveProject(leaving.about?.name ?? "")}
        detail={text.leaveProjectDetail}
        confirm={text.leave}
        onConfirm={() => {
          leaving.close()
          const { id, access } = leaving.about!
          void tryTo(async () => {
            await access.client.leaveProject({ params: { project: id } })
            onChange()
          })
        }}
        onClose={leaving.close}
      />
      <ConfirmDialog
        open={stuck.open}
        title={text.onlyOwner(stuck.about?.name ?? "")}
        detail={text.onlyOwnerDetail}
        confirm={text.share}
        onConfirm={() => {
          stuck.close()
          void share(stuck.about!)
        }}
        onClose={stuck.close}
      />
    </>
  )
  return { ...actions, dialogs }
}
