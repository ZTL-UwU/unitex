import type { Role } from "@unitex/server-api"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@unitex/ui/components/select"

import { useText } from "../text.ts"

/** Says what each role may do. */
export function RoleSelect({
  roles,
  value,
  onChange,
  className,
  ...trigger
}: {
  roles: readonly Role[]
  value: Role
  onChange: (role: Role) => void
  className?: string
  id?: string
  disabled?: boolean
  "aria-label"?: string
  "aria-describedby"?: string
}) {
  const text = useText()
  return (
    <Select
      items={roles.map((role) => ({ value: role, label: text.role[role] }))}
      value={value}
      onValueChange={(role) => role && role !== value && onChange(role)}
    >
      <SelectTrigger {...trigger} className={className}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent
        alignItemWithTrigger={false}
        align="end"
        className="w-auto"
      >
        {roles.map((role) => (
          <SelectItem key={role} value={role}>
            <span className="flex flex-col">
              {text.role[role]}
              <span className="text-xs text-muted-foreground">
                {text.roleDetail[role]}
              </span>
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
