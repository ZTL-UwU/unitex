import type { EnginePlace } from "@unitex/compiler-api/choose-engine"
import { Button } from "@unitex/ui/components/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@unitex/ui/components/dropdown-menu"
import { ChevronDownIcon, CircleSlashIcon } from "lucide-react"

import { type Text, useText } from "../text.ts"
import { type Match, MatchLabel, MatchSign } from "./match-label.tsx"

export interface EngineOption {
  /**
   * Unique in the list. The same driver can be here and on the server, so its
   * own ID is not enough.
   */
  id: string
  /** Such as "Texyon". */
  name: string
  place: EnginePlace
  match: Match
  /** Why it cannot be chosen, such as "not installed". */
  unavailable?: string
}

export function placeText(place: EngineOption["place"], text: Text): string {
  return {
    browser: text.inBrowser,
    local: text.onComputer,
    server: text.onServer,
  }[place]
}

/** Shows the engine in use, and lets this person choose another. */
export function EnginePicker({
  engines,
  activeId,
  choice,
  target,
  onChoose,
  onSettings,
  onComputerSettings,
}: {
  engines: readonly EngineOption[]
  /** The engine in use. Null if none can build the project. */
  activeId: string | null
  /** What this person chose. Null leaves it to the app. */
  choice: string | null
  /** What the project needs, such as "pdfLaTeX, TeX Live 2026". */
  target: string
  onChoose: (id: string | null) => void
  /** Opens what the project needs, which is the same for everyone. */
  onSettings?: () => void
  /** Opens what is on this computer. */
  onComputerSettings?: () => void
}) {
  const text = useText()
  const active = engines.find((engine) => engine.id === activeId)
  const name = active?.name ?? text.noEngine
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="outline"
            size="sm"
            className="min-w-7 gap-1.5 pr-2 pl-2.5 max-sm:gap-0.5 max-sm:px-1.5"
          />
        }
      >
        <span className="sr-only">{text.engine}</span>
        <span className="max-w-32 truncate max-sm:sr-only" title={name}>
          {name}
        </span>
        {active && <MatchSign match={active.match} />}
        {!active && <CircleSlashIcon className="sm:hidden" />}
        <ChevronDownIcon className="text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-80 max-w-[92vw]">
        <DropdownMenuGroup>
          <DropdownMenuLabel>{text.projectNeeds(target)}</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={choice ?? ""}
            onValueChange={(id) => onChoose((id as string) || null)}
          >
            <DropdownMenuRadioItem value="" closeOnClick>
              {text.automatic}
            </DropdownMenuRadioItem>
            {engines.map((engine) => (
              <DropdownMenuRadioItem
                key={engine.id}
                value={engine.id}
                disabled={engine.unavailable !== undefined}
                closeOnClick
                // Faded text would hide the reason.
                className="data-disabled:text-muted-foreground data-disabled:opacity-100"
              >
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate">{engine.name}</span>
                  <span className="text-xs text-muted-foreground!">
                    {placeText(engine.place, text)}
                    {engine.unavailable && `: ${engine.unavailable}`}
                  </span>
                </span>
                {engine.unavailable === undefined && (
                  <MatchLabel match={engine.match} />
                )}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
        {(onSettings || onComputerSettings) && <DropdownMenuSeparator />}
        {onSettings && (
          <DropdownMenuItem onClick={onSettings}>
            {text.projectSettings}
          </DropdownMenuItem>
        )}
        {onComputerSettings && (
          <DropdownMenuItem onClick={onComputerSettings}>
            {text.computerSettings}
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Keeps the place of `EnginePicker` until the engines are known. */
export function EnginePickerPlace() {
  const text = useText()
  return (
    <Button
      variant="outline"
      size="sm"
      disabled
      aria-label={text.engine}
      className="min-w-7 justify-end pr-2 max-sm:justify-center max-sm:px-1.5 sm:w-20"
    >
      <ChevronDownIcon />
    </Button>
  )
}
