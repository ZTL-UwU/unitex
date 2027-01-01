/** Whether an optional engine is part of the build. */
export function hasEngine(
  name: "UNITEX_TEXYON" | "UNITEX_RTEX" | "UNITEX_TEX"
): boolean {
  const value = process.env[name]
  if (value === undefined || value === "on") return true
  if (value === "off") return false
  throw new Error(`${name} must be "on", "off" or unset.`)
}
