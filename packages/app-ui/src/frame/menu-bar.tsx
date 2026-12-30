import { Button } from "@unitex/ui/components/button"
import {
  DropdownMenu,
  DropdownMenuTrigger,
} from "@unitex/ui/components/dropdown-menu"
import {
  Menubar,
  MenubarCheckboxItem,
  MenubarContent,
  MenubarGroup,
  MenubarItem,
  MenubarLabel,
  MenubarMenu,
  MenubarRadioGroup,
  MenubarRadioItem,
  MenubarSeparator,
  MenubarShortcut,
  MenubarTrigger,
} from "@unitex/ui/components/menubar"
import { EllipsisIcon } from "lucide-react"
import { type ComponentProps, Fragment, type ReactNode, useRef } from "react"

import { useText } from "../text.ts"
import { useFrame } from "./frame-context.ts"
import type { Menu, MenuEntry } from "./menus.ts"

type Root = Pick<ComponentProps<typeof MenubarMenu>, "onOpenChange">

/** The menus of the top bar, side by side. */
export function MenuBar({ menus }: { menus: readonly Menu[] }) {
  const { area, root, content, onCommand } = useFocusReturn()
  return (
    <Menubar {...area} className="h-7 shrink-0 border-0 p-0">
      {menus.map(({ label, groups }) => (
        <MenubarMenu key={label} {...root(label)}>
          <MenubarTrigger
            data-menu={label}
            className="h-full px-2 font-normal focus-visible:ring-3 focus-visible:ring-ring/30 sm:px-2.5"
          >
            {label}
          </MenubarTrigger>
          <MenubarContent {...content(label)} className="w-auto min-w-44">
            <Groups groups={groups} onCommand={onCommand} />
          </MenubarContent>
        </MenubarMenu>
      ))}
    </Menubar>
  )
}

/** The same in one menu, where there is no room for a bar. */
export function MenuButton({ menus }: { menus: readonly Menu[] }) {
  const text = useText()
  const { area, root, content, onCommand } = useFocusReturn()
  return (
    <DropdownMenu {...root(text.more)}>
      <DropdownMenuTrigger
        {...area}
        data-menu={text.more}
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={text.more}
            title={text.more}
          />
        }
      >
        <EllipsisIcon />
      </DropdownMenuTrigger>
      <MenubarContent
        {...content(text.more)}
        align="end"
        alignOffset={0}
        className="w-auto min-w-48"
      >
        <Groups
          groups={menus.flatMap(({ groups }) => groups)}
          onCommand={onCommand}
        />
      </MenubarContent>
    </DropdownMenu>
  )
}

function Groups({
  groups,
  onCommand,
}: {
  groups: Menu["groups"]
  onCommand: () => void
}) {
  // Marks have a column of their own, which the other names keep free.
  // `false` would count as true, because the style asks for the attribute.
  const inset =
    groups.flat().some(({ type }) => type !== "command") || undefined
  return groups.map((group, index) => (
    <Fragment key={index}>
      {index > 0 && <MenubarSeparator />}
      <MenubarGroup>
        {group.map((entry) => (
          <Entry
            key={entry.label}
            entry={entry}
            inset={inset}
            onCommand={onCommand}
          />
        ))}
      </MenubarGroup>
    </Fragment>
  ))
}

function Entry({
  entry,
  inset,
  onCommand,
}: {
  entry: MenuEntry
  inset: true | undefined
  /** Called before the command itself. */
  onCommand: () => void
}): ReactNode {
  const { type, label } = entry
  switch (type) {
    case "command":
      return (
        <MenubarItem
          inset={inset}
          disabled={!entry.onSelect}
          onClick={() => {
            onCommand()
            entry.onSelect?.()
          }}
        >
          {label}
          {entry.keys && (
            <MenubarShortcut className="pl-4 tracking-normal">
              {entry.keys}
            </MenubarShortcut>
          )}
        </MenubarItem>
      )
    case "switch":
      return (
        <MenubarCheckboxItem
          checked={entry.isOn}
          onCheckedChange={(isOn) => {
            onCommand()
            entry.onChange(isOn)
          }}
          closeOnClick
        >
          {label}
        </MenubarCheckboxItem>
      )
    case "choice":
      return (
        <>
          {entry.showLabel && (
            <MenubarLabel inset={inset}>{label}</MenubarLabel>
          )}
          <MenubarRadioGroup
            aria-label={label}
            value={entry.value}
            onValueChange={(value: string) => {
              onCommand()
              entry.onChoose(value)
            }}
          >
            {entry.options.map(({ value, label }) => (
              <MenubarRadioItem key={value} value={value} closeOnClick>
                {label}
              </MenubarRadioItem>
            ))}
          </MenubarRadioGroup>
        </>
      )
  }
}

/**
 * Lets people go on where they were. Whoever opened a menu with the mouse gets
 * the focus back to where it was before. Whoever came with the keyboard goes
 * back to the menu's name, or after a command to the text.
 */
function useFocusReturn() {
  const frame = useFrame()
  const before = useRef<HTMLElement>(null)
  const isByKeyboard = useRef(false)
  const reason = useRef("")
  /** The menu that opened last. */
  const latest = useRef("")

  const target = (isDone: boolean) => {
    const element = !isByKeyboard.current
      ? before.current
      : isDone
        ? frame?.lastInEditor()
        : null
    return element?.isConnected && !element.closest("[inert]") ? element : null
  }

  return {
    /**
     * For what holds the names of the menus. React also brings here what
     * happens in the menus themselves.
     */
    area: {
      onPointerDownCapture: ({ currentTarget, target }: React.PointerEvent) => {
        if (!currentTarget.contains(target as Node)) return
        isByKeyboard.current = false
        const { activeElement: now } = document
        // The bar or an open menu has it if this is not the first press.
        if (
          now instanceof HTMLElement &&
          !currentTarget.contains(now) &&
          !now.closest("[role=menu]")
        ) {
          before.current = now === document.body ? null : now
        }
      },
      onKeyDownCapture: (event: React.KeyboardEvent) => {
        // Escape opens nothing, and can close what the mouse has just opened.
        if (event.key === "Escape") return
        if (event.currentTarget.contains(event.target as Node)) {
          isByKeyboard.current = true
        }
      },
    },
    root: (menu: string): Root => ({
      onOpenChange: (isOpen, details) => {
        if (isOpen) latest.current = menu
        else reason.current = details.reason
      },
    }),
    content: (menu: string) => ({
      "data-menu": menu,
      finalFocus: () => {
        // This comes when the menu has faded out, which can be after the next
        // one was opened, and even closed.
        if (latest.current !== menu) return
        // Or a dialog has opened. Its own name has it for a moment after a press.
        const now = document.activeElement
        const place = now?.closest<HTMLElement>("[data-menu]")?.dataset.menu
        if (now !== document.body && place !== menu) return
        return target(reason.current === "item-press") ?? true
      },
    }),
    /**
     * Before a command runs. A dialog that it opens gives the focus back to
     * what had it then, and not to a menu that is gone.
     */
    onCommand: () => target(true)?.focus({ preventScroll: true }),
  }
}
