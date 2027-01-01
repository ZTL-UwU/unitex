import type { EngineOption, Text } from "@unitex/app-ui"
import type {
  EngineChoice,
  EngineOffer,
  EngineRef,
} from "@unitex/compiler-api/choose-engine"

import type { AvailableEngine } from "../compile-session.ts"

export const refOf = ({ driver, place }: AvailableEngine | EngineOffer) => ({
  id: driver.id,
  place,
})
export const keyOf = ({ id, place }: EngineRef) => `${id} ${place}`

export const refOfKey = (key: string): EngineRef => {
  const [id, place] = key.split(" ") as [string, EngineRef["place"]]
  return { id, place }
}

export const offerOption = (
  offer: EngineOffer,
  engines: readonly AvailableEngine[]
): EngineOption => {
  const key = keyOf(refOf(offer))
  return {
    id: key,
    name:
      engines.find((engine) => keyOf(refOf(engine)) === key)?.name ??
      offer.info.name,
    place: offer.place,
    match: offer.mismatch ? "approximate" : "exact",
  }
}

/** For `SomethingMissing`. What an engine in the browser reads is on the server. */
export function missingOf(unavailable: EngineChoice["unavailable"]) {
  const lacking = unavailable.filter(({ missing }) => missing.length > 0)
  return {
    items: lacking.flatMap(({ missing }) => missing),
    isOnServer: lacking.every(({ place }) => place === "browser"),
  }
}

/** Those for the project's language, always in the same order. */
export function engineOptions(
  engines: readonly AvailableEngine[],
  { chosen, alternatives, unavailable }: EngineChoice,
  text: Text
): EngineOption[] {
  const offers = chosen ? [chosen, ...alternatives] : alternatives
  return engines.flatMap((engine) => {
    const key = keyOf(refOf(engine))
    // The chosen one can turn out to lack something.
    const problem = unavailable.find((other) => keyOf(other) === key)
    if (!problem) {
      const offer = offers.find((offer) => keyOf(refOf(offer)) === key)
      return offer ? offerOption(offer, engines) : []
    }
    const { name, place } = engine
    const [lack] = problem.missing
    const why =
      problem.reason !== "missing"
        ? text.engineBroken
        : place === "browser" && lack
          ? // What such an engine reads comes from the server.
            text.engineLacks(lack.name)
          : text.engineMissing
    return { id: key, name, place, match: "approximate", unavailable: why }
  })
}
