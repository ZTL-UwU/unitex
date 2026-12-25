import {
  can,
  invitedRoleSchema,
  roleSchema,
  type Role,
} from "@unitex/server-api"
import { Alert, AlertDescription } from "@unitex/ui/components/alert"
import { Badge } from "@unitex/ui/components/badge"
import { Checkbox } from "@unitex/ui/components/checkbox"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@unitex/ui/components/dialog"
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
} from "@unitex/ui/components/field"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
} from "@unitex/ui/components/item"
import { cn } from "@unitex/ui/lib/utils"
import { TriangleAlertIcon, XIcon } from "lucide-react"
import {
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react"

import { ConfirmDialog } from "../dialogs/confirm-dialog.tsx"
import { useDialog } from "../dialogs/use-dialog.ts"
import { IconButton } from "../icon-button.tsx"
import { MemberAvatar } from "../people/person-avatar.tsx"
import { useText } from "../text.ts"
import {
  InviteByLink,
  OpenInvitations,
  type OpenInvitation,
} from "./invitations.tsx"
import { RoleSelect } from "./role-select.tsx"

export interface ProjectMember {
  id: string
  name: string
  /** Null unless whoever looks may see it. */
  email: string | null
  role: Role
}

export interface Sharing {
  projectName: string
  members: readonly ProjectMember[]
  /** Empty for those who may not see them. */
  invitations: readonly OpenInvitation[]
}

/** For a title that takes the focus when the row that had it is gone. */
function useFocusIfLost(open: boolean, ...lists: (readonly unknown[])[]) {
  const title = useRef<HTMLHeadingElement>(null)
  const count = lists.map(({ length }) => length).join()
  useEffect(() => {
    if (open && document.activeElement === document.body) title.current?.focus()
  }, [open, count])
  return title
}

/** A part of a dialog. */
function Section({
  title,
  isTitleHidden = false,
  children,
  ref,
}: {
  title: string
  /** If the title of the dialog says it already. */
  isTitleHidden?: boolean
  children: ReactNode
  ref?: React.Ref<HTMLHeadingElement>
}) {
  const id = useId()
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <h3
        ref={ref}
        id={id}
        tabIndex={-1}
        className={isTitleHidden ? "sr-only" : "font-medium outline-none"}
      >
        {title}
      </h3>
      {children}
    </section>
  )
}

function Problem({ children }: { children: string | null }) {
  return (
    <div role="alert" className="empty:hidden">
      {children && (
        <Alert role="presentation">
          <TriangleAlertIcon className="text-warning!" />
          <AlertDescription>{children}</AlertDescription>
        </Alert>
      )}
    </div>
  )
}

/** Who has access to a project. Owners can change it. */
export function ShareDialog({
  open,
  sharing,
  ownId,
  problem,
  link,
  isBusy,
  onChangeRole,
  onRemove,
  onInvite,
  onRevoke,
  onClose,
}: {
  open: boolean
  /** Keep it while the dialog fades out. */
  sharing: Sharing | null
  /** Of whoever looks. */
  ownId: string
  /** Why the last thing did not work. */
  problem: string | null
  /** Of the invitation just made. */
  link: string | null
  isBusy: boolean
  onChangeRole: (member: ProjectMember, role: Role) => void
  onRemove: (member: ProjectMember, revoke: readonly OpenInvitation[]) => void
  onInvite: (role: Role, days: number) => void
  onRevoke: (invitation: OpenInvitation) => void
  onClose: () => void
}) {
  const text = useText()
  const removing = useDialog<ProjectMember>()
  const demoting = useDialog<{ member: ProjectMember; role: Role }>()
  const { projectName = "", members = [], invitations = [] } = sharing ?? {}
  const ownRole = members.find(({ id }) => id === ownId)?.role
  const isManager = ownRole !== undefined && can(ownRole, "manage")
  const owners = members.filter(({ role }) => role === "owner")
  const title = useFocusIfLost(open, members, invitations)

  return (
    <Dialog open={open} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90svh] grid-cols-[minmax(0,1fr)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="pr-8 wrap-anywhere">
            {isManager
              ? text.shareProject(projectName)
              : text.membersOf(projectName)}
          </DialogTitle>
        </DialogHeader>
        <Problem>{problem}</Problem>
        {isManager && (
          <Section title={text.inviteByLink}>
            <InviteByLink
              roles={invitedRoleSchema.options}
              link={link}
              isBusy={isBusy}
              onCreate={(days, role) => role && onInvite(role, days)}
            />
          </Section>
        )}
        <Section ref={title} title={text.members} isTitleHidden={!isManager}>
          <ItemGroup aria-label={text.members} className="gap-0!">
            {members.map((member) => (
              <MemberRow
                key={member.id}
                member={member}
                isSelf={member.id === ownId}
                isOnlyOwner={member.role === "owner" && owners.length === 1}
                isManager={isManager}
                onChangeRole={(role) =>
                  member.id === ownId
                    ? demoting.show({ member, role })
                    : onChangeRole(member, role)
                }
                onRemove={() => removing.show(member)}
              />
            ))}
          </ItemGroup>
        </Section>
        {invitations.length > 0 && (
          <Section title={text.openInvitations}>
            <OpenInvitations invitations={invitations} onRevoke={onRevoke} />
          </Section>
        )}
        <RemoveMemberDialog
          open={removing.open}
          member={removing.about}
          invitations={invitations}
          onRemove={(revoke) => {
            removing.close()
            onRemove(removing.about!, revoke)
          }}
          onClose={removing.close}
          focusAfter={title}
        />
        <ConfirmDialog
          open={demoting.open}
          destructive
          title={text.giveUpOwner}
          detail={text.giveUpOwnerDetail}
          confirm={text.change}
          onConfirm={() => {
            demoting.close()
            const { member, role } = demoting.about!
            onChangeRole(member, role)
          }}
          onClose={demoting.close}
        />
      </DialogContent>
    </Dialog>
  )
}

function MemberRow({
  member: { name, email, role },
  isSelf,
  isOnlyOwner,
  isManager,
  onChangeRole,
  onRemove,
}: {
  member: ProjectMember
  isSelf: boolean
  isOnlyOwner: boolean
  isManager: boolean
  onChangeRole: (role: Role) => void
  onRemove: () => void
}) {
  const text = useText()
  const id = useId()
  return (
    <Item
      role="listitem"
      size="xs"
      className={cn(
        "min-h-12 flex-nowrap gap-3 px-0",
        // On a phone, the name needs the whole width.
        isManager && "max-sm:flex-wrap max-sm:gap-y-2"
      )}
    >
      <ItemMedia>
        <MemberAvatar name={name} />
      </ItemMedia>
      <ItemContent className="min-w-0 gap-0">
        <div className="flex min-w-0 items-center gap-2">
          <span title={name} className="truncate font-medium">
            {name}
          </span>
          {isSelf && <Badge variant="secondary">{text.you}</Badge>}
        </div>
        {email && (
          <ItemDescription
            title={email}
            className="line-clamp-1 text-xs wrap-anywhere"
          >
            {email}
          </ItemDescription>
        )}
        {isManager && isOnlyOwner && (
          <ItemDescription id={id} className="text-xs">
            {text.onlyOwnerHere}
          </ItemDescription>
        )}
      </ItemContent>
      <ItemActions
        className={cn("gap-1", isManager && "max-sm:basis-full max-sm:pl-11")}
      >
        {isManager ? (
          <>
            <RoleSelect
              aria-label={text.roleOf(name)}
              aria-describedby={isOnlyOwner ? id : undefined}
              roles={roleSchema.options}
              value={role}
              disabled={isOnlyOwner}
              onChange={onChangeRole}
              className="w-32 max-sm:flex-1"
            />
            {/* Leaving is in the list of projects. Keep the place. */}
            <IconButton
              label={text.removeMember(name)}
              disabled={isSelf}
              className={isSelf ? "invisible" : undefined}
              onClick={onRemove}
            >
              <XIcon />
            </IconButton>
          </>
        ) : (
          <span className="text-muted-foreground">{text.role[role]}</span>
        )}
      </ItemActions>
    </Item>
  )
}

/** Someone who is removed may still have a link that lets them in again. */
function RemoveMemberDialog({
  open,
  member,
  invitations,
  onRemove,
  onClose,
  focusAfter,
}: {
  open: boolean
  member: ProjectMember | null
  invitations: readonly OpenInvitation[]
  onRemove: (revoke: readonly OpenInvitation[]) => void
  onClose: () => void
  focusAfter: RefObject<HTMLElement | null>
}) {
  const text = useText()
  const id = useId()
  const [revokes, setRevokes] = useState(true)
  return (
    <ConfirmDialog
      open={open}
      destructive
      title={text.removeMemberTitle(member?.name ?? "")}
      detail={text.removeMemberDetail}
      confirm={text.remove}
      onConfirm={() => onRemove(revokes ? invitations : [])}
      onClose={onClose}
      focusAfter={focusAfter}
    >
      {invitations.length > 0 && (
        <div className="flex min-w-0 flex-col gap-3 text-sm">
          <Field orientation="horizontal">
            <Checkbox
              id={id}
              aria-describedby={`${id}-more`}
              checked={revokes}
              onCheckedChange={setRevokes}
            />
            <FieldContent>
              <FieldLabel htmlFor={id}>
                {text.alsoRevoke(invitations.length)}
              </FieldLabel>
              <FieldDescription id={`${id}-more`}>
                {text.alsoRevokeDetail}
              </FieldDescription>
            </FieldContent>
          </Field>
          <div
            className="max-h-36 overflow-y-auto rounded-xl border px-3"
            tabIndex={0}
          >
            <OpenInvitations invitations={invitations} />
          </div>
        </div>
      )}
    </ConfirmDialog>
  )
}

/** An administrator lets people create accounts. */
export function InviteToServerDialog({
  open,
  invitations,
  problem,
  link,
  isBusy,
  onInvite,
  onRevoke,
  onClose,
}: {
  open: boolean
  invitations: readonly OpenInvitation[]
  problem: string | null
  link: string | null
  isBusy: boolean
  onInvite: (days: number) => void
  onRevoke: (invitation: OpenInvitation) => void
  onClose: () => void
}) {
  const text = useText()
  const title = useFocusIfLost(open, invitations)
  return (
    <Dialog open={open} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90svh] grid-cols-[minmax(0,1fr)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle ref={title} tabIndex={-1} className="outline-none">
            {text.inviteToServer}
          </DialogTitle>
          <DialogDescription>{text.inviteToServerDetail}</DialogDescription>
        </DialogHeader>
        <Problem>{problem}</Problem>
        <InviteByLink link={link} isBusy={isBusy} onCreate={onInvite} />
        {invitations.length > 0 && (
          <Section title={text.openInvitations}>
            <OpenInvitations invitations={invitations} onRevoke={onRevoke} />
          </Section>
        )}
      </DialogContent>
    </Dialog>
  )
}
