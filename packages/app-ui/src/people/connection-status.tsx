import { Button } from "@unitex/ui/components/button"
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from "@unitex/ui/components/popover"
import { Spinner } from "@unitex/ui/components/spinner"
import { cn } from "@unitex/ui/lib/utils"
import { CloudOffIcon } from "lucide-react"

import { useText } from "../text.ts"

/** `sending`: online, and the server does not have the last changes yet. */
export type Connection = "online" | "offline" | "reconnecting" | "sending"

/**
 * What is true of this person's changes:
 * - `kept`: they are stored here, and are sent later.
 * - `not-stored`: they are only in this window.
 * - `only-in-window`: they are not stored, and will not be sent either.
 * - `not-taken`: they may not edit any more, so nobody else gets them.
 * - `none`: they can only read, and there are none.
 */
export type OwnChanges =
  "kept" | "not-stored" | "only-in-window" | "not-taken" | "none"

/** Shows nothing while everyone has everything. */
export function ConnectionStatus({
  connection,
  changes = "kept",
}: {
  connection: Connection
  changes?: OwnChanges
}) {
  const text = useText()
  return (
    <>
      <span role="status" className="sr-only">
        {connection !== "online" && text[connection]}
      </span>
      {connection !== "online" && (
        <Popover>
          <PopoverTrigger
            render={
              <Button
                variant="ghost"
                size="sm"
                aria-label={text[connection]}
                className={cn(
                  "px-2 font-normal",
                  // Nothing is wrong while it sends.
                  connection === "sending"
                    ? "text-muted-foreground"
                    : "text-warning hover:text-warning"
                )}
              />
            }
          >
            {connection === "offline" ? (
              <CloudOffIcon />
            ) : (
              <Spinner role="presentation" aria-label={undefined} aria-hidden />
            )}
            <span className="max-md:sr-only">{text[connection]}</span>
          </PopoverTrigger>
          <PopoverContent align="start">
            {/* In a narrow window, the button has no text. */}
            <PopoverTitle>{text[connection]}</PopoverTitle>
            <PopoverDescription>
              {changes === "kept"
                ? text[`${connection}Detail`]
                : {
                    "not-stored": text.unstoredDetail,
                    "only-in-window": text.onlyInWindow,
                    "not-taken": text.notTakenOffline,
                    none: text.viewOffline,
                  }[changes]}
            </PopoverDescription>
          </PopoverContent>
        </Popover>
      )}
    </>
  )
}
