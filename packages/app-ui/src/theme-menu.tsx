import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@unitex/ui/components/dropdown-menu"
import { Button } from "@unitex/ui/components/button"
import { MonitorIcon, MoonIcon, SunIcon } from "lucide-react"

import { useText } from "./text.ts"

export type Theme = "light" | "dark" | "system"
const icons = { light: SunIcon, dark: MoonIcon, system: MonitorIcon }

export function ThemeMenu({
  theme,
  onThemeChange,
}: {
  theme: Theme
  onThemeChange: (theme: Theme) => void
}) {
  const text = useText()
  const Icon = icons[theme]
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`${text.theme}: ${text[theme]}`}
            title={text.theme}
          />
        }
      >
        <Icon />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-36">
        <DropdownMenuGroup>
          <DropdownMenuLabel>{text.theme}</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={theme}
            onValueChange={(value) => onThemeChange(value as Theme)}
          >
            {(["light", "dark", "system"] as const).map((value) => {
              const ItemIcon = icons[value]
              return (
                <DropdownMenuRadioItem key={value} value={value} closeOnClick>
                  <ItemIcon />
                  {text[value]}
                </DropdownMenuRadioItem>
              )
            })}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
