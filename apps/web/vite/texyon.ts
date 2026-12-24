export function texyonEnabled(value = process.env.UNITEX_TEXYON): boolean {
  if (value === undefined || value === "on") return true
  if (value === "off") return false
  throw new Error('UNITEX_TEXYON must be "on", "off" or unset.')
}
