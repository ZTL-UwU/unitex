import { Button } from "@unitex/ui/components/button"
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTrigger,
} from "@unitex/ui/components/popover"
import { Spinner } from "@unitex/ui/components/spinner"
import { CloudOffIcon } from "lucide-react"

import { useText } from "../text.ts"

export type Connection = "online" | "offline" | "reconnecting"

/** Shows nothing while online. */
export function ConnectionStatus({ connection }: { connection: Connection }) {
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
                className="px-2 font-normal text-warning hover:text-warning"
              />
            }
          >
            {connection === "offline" ? (
              <CloudOffIcon />
            ) : (
              <Spinner role="presentation" aria-label={undefined} aria-hidden />
            )}
            <span className="max-sm:sr-only">{text[connection]}</span>
          </PopoverTrigger>
          <PopoverContent align="start" aria-label={text[connection]}>
            <PopoverDescription>
              {text[`${connection}Detail`]}
            </PopoverDescription>
          </PopoverContent>
        </Popover>
      )}
    </>
  )
}
