import { AppWindowIcon, CloudIcon, HardDriveIcon } from "lucide-react"

/** Where something is: in this app, on this device, or in the cloud. */
export type PlaceKind = "app" | "local" | "cloud"

/** The icon of a place. Nothing, where the place has no kind. */
export function PlaceIcon({
  kind,
  className,
}: {
  kind?: PlaceKind
  className?: string
}) {
  return kind === "cloud" ? (
    <CloudIcon className={className} />
  ) : kind === "local" ? (
    <HardDriveIcon className={className} />
  ) : kind === "app" ? (
    <AppWindowIcon className={className} />
  ) : null
}
