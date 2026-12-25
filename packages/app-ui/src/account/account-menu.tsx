import { Button } from "@unitex/ui/components/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@unitex/ui/components/dropdown-menu"
import { LogOutIcon, UserIcon, UserPlusIcon } from "lucide-react"

import { initials, MemberAvatar } from "../people/person-avatar.tsx"
import { useText } from "../text.ts"

/** Who is signed in, in the top bar. */
export function AccountMenu({
  account,
  onAccount,
  onInvite,
  onSignOut,
}: {
  account: { name: string; email: string }
  onAccount: () => void
  /** Only for administrators. */
  onInvite?: () => void
  onSignOut: () => void
}) {
  const text = useText()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            // People who speak to their computer say what they see.
            aria-label={text.accountOf(account.name, initials(account.name))}
            title={account.name}
          />
        }
      >
        <MemberAvatar name={account.name} size="sm" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuGroup>
          <DropdownMenuLabel>
            <span className="block truncate text-sm font-medium text-foreground">
              {account.name}
            </span>
            <span className="block truncate">{account.email}</span>
          </DropdownMenuLabel>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={onAccount}>
          <UserIcon />
          {text.account}
        </DropdownMenuItem>
        {onInvite && (
          <DropdownMenuItem onClick={onInvite}>
            <UserPlusIcon />
            {text.inviteToServer}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onClick={onSignOut}>
          <LogOutIcon />
          {text.signOut}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
