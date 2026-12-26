import type { EnginePlace } from "@unitex/compiler-api/choose-engine"
import { Button } from "@unitex/ui/components/button"
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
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
import { type Match, MatchLabel } from "./match-label.tsx"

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
  experiment,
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
  /** Adds the experimental engine to the list, on this device. */
  experiment?: {
    name: string
    isOn: boolean
    onChange: (isOn: boolean) => void
  }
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
            variant="ghost"
            size="sm"
            className="px-2 max-md:[&_[data-label]]:sr-only"
          />
        }
      >
        <span className="sr-only">{text.engine}</span>
        <span className="max-sm:sr-only">{name}</span>
        {active ? (
          <MatchLabel match={active.match} />
        ) : (
          <CircleSlashIcon className="sm:hidden" />
        )}
        <ChevronDownIcon className="text-muted-foreground max-sm:hidden" />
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
        {experiment && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuCheckboxItem
              checked={experiment.isOn}
              onCheckedChange={experiment.onChange}
            >
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate">
                  {text.tryEngine(experiment.name)}
                </span>
                <span className="text-xs text-muted-foreground!">
                  {text.experimentalEngineDetail}
                </span>
              </span>
            </DropdownMenuCheckboxItem>
          </>
        )}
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
