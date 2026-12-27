import type { Role } from "@unitex/server-api"
import { Button } from "@unitex/ui/components/button"
import { Field, FieldLabel } from "@unitex/ui/components/field"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@unitex/ui/components/input-group"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@unitex/ui/components/item"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@unitex/ui/components/select"
import { CheckIcon, CopyIcon } from "lucide-react"
import { useId, useRef, useState } from "react"

import { useText } from "../text.ts"
import { RoleSelect } from "./role-select.tsx"

/** One that nobody has used yet. */
export interface OpenInvitation {
  id: string
  /** Null if it only creates an account. */
  role: Role | null
  createdAt: Date
  /** Null if it never expires. */
  expiresAt: Date | null
}

/** Days. The select takes null for no choice, so it cannot stand for never. */
const lifetimes = [1, 7, 30, "never"] as const
type Lifetime = (typeof lifetimes)[number]

/** Makes a link, which is shown once. */
export function InviteByLink({
  roles,
  link,
  isBusy,
  onCreate,
}: {
  /** Left out if the link only creates an account. */
  roles?: readonly Role[]
  /** The one just made. */
  link: string | null
  isBusy: boolean
  /** Without days, the link never expires. */
  onCreate: (days: number | null, role: Role | null) => void
}) {
  const text = useText()
  const id = useId()
  const [role, setRole] = useState<Role>("editor")
  const [lifetime, setLifetime] = useState<Lifetime>(7)
  const label = (value: Lifetime) =>
    value === "never" ? text.never : text.days(value)
  return (
    <div className="flex flex-col gap-4">
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(event) => {
          event.preventDefault()
          if (isBusy) return
          onCreate(lifetime === "never" ? null : lifetime, roles ? role : null)
        }}
      >
        {roles && (
          <Field className="w-32 gap-2 max-sm:flex-1">
            <FieldLabel htmlFor={`${id}-role`}>{text.inviteRole}</FieldLabel>
            <RoleSelect
              id={`${id}-role`}
              roles={roles}
              value={role}
              onChange={setRole}
              className="w-full"
            />
          </Field>
        )}
        <Field className="w-32 gap-2 max-sm:flex-1">
          <FieldLabel htmlFor={`${id}-days`}>{text.expiresAfter}</FieldLabel>
          <Select<Lifetime>
            items={lifetimes.map((value) => ({ value, label: label(value) }))}
            value={lifetime}
            onValueChange={(value) => value !== null && setLifetime(value)}
          >
            <SelectTrigger id={`${id}-days`} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent alignItemWithTrigger={false}>
              {lifetimes.map((value) => (
                <SelectItem key={value} value={value}>
                  {label(value)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Button
          type="submit"
          disabled={isBusy}
          focusableWhenDisabled
          className={roles && "max-sm:w-full"}
        >
          {text.createLink}
        </Button>
      </form>
      {/* It has to be there before the text, or nobody hears of it. */}
      <div role="status" className="empty:hidden">
        {link && <CreatedLink key={link} link={link} />}
      </div>
    </div>
  )
}

function CreatedLink({ link }: { link: string }) {
  const text = useText()
  const input = useRef<HTMLInputElement>(null)
  const [state, setState] = useState<"new" | "copied" | "failed">("new")
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link)
      setState("copied")
    } catch {
      input.current?.select()
      setState("failed")
    }
  }
  return (
    <div className="flex flex-col gap-2">
      <InputGroup>
        <InputGroupInput
          ref={input}
          readOnly
          aria-label={text.invitationLink}
          value={link}
          onFocus={(event) => event.target.select()}
        />
        <InputGroupAddon align="inline-end">
          <InputGroupButton onClick={() => void copy()}>
            {state === "copied" ? <CheckIcon /> : <CopyIcon />}
            {state === "copied" ? text.copied : text.copyLink}
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
      <p className="text-muted-foreground">
        {state === "failed" ? text.notCopied : text.linkDetail}
      </p>
    </div>
  )
}

export function OpenInvitations({
  invitations,
  onRevoke,
}: {
  invitations: readonly OpenInvitation[]
  /** Without it they are only listed. */
  onRevoke?: (invitation: OpenInvitation) => void
}) {
  const text = useText()
  const [now] = useState(() => new Date())
  return (
    <ItemGroup aria-label={text.openInvitations} className="gap-0!">
      {invitations.map((invitation) => {
        const { id, role, createdAt, expiresAt } = invitation
        const what = text.invitationFor(role)
        const times = text.invitationTimes(createdAt, expiresAt, now)
        return (
          <Item
            key={id}
            role="listitem"
            size="xs"
            className="gap-x-3 gap-y-2 px-0"
          >
            {/* If it would get less, the button goes below. */}
            <ItemContent className="min-w-0 basis-32 gap-0">
              <ItemTitle>{what}</ItemTitle>
              <ItemDescription className="text-xs">{times}</ItemDescription>
            </ItemContent>
            {onRevoke && (
              <ItemActions>
                <Button
                  size="sm"
                  variant="outline"
                  aria-label={text.revokeInvitation(what, times)}
                  onClick={() => onRevoke(invitation)}
                >
                  {text.revoke}
                </Button>
              </ItemActions>
            )}
          </Item>
        )
      })}
    </ItemGroup>
  )
}
