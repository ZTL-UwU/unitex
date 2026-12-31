/**
 * SHA-256 without waiting. The browser's own only answers later, but TeX reads
 * its files from inside a call and has to get them there.
 */
const primes = (() => {
  const found: number[] = []
  for (let n = 2; found.length < 64; n++) {
    if (found.every((prime) => n % prime !== 0)) found.push(n)
  }
  return found
})()
const fraction = (value: number) => ((value % 1) * 2 ** 32) | 0
const constants = Int32Array.from(primes, (prime) => fraction(Math.cbrt(prime)))
const start = Int32Array.from(primes.slice(0, 8), (prime) =>
  fraction(Math.sqrt(prime))
)

export function sha256(data: Uint8Array): string {
  const state = start.slice()
  const words = new Int32Array(64)
  const run = (view: DataView, at: number) => {
    for (let i = 0; i < 16; i++) words[i] = view.getInt32(at + 4 * i)
    for (let i = 16; i < 64; i++) {
      const a = words[i - 15]!
      const b = words[i - 2]!
      const low = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3)
      const high =
        ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10)
      words[i] = (words[i - 16]! + low + words[i - 7]! + high) | 0
    }
    let [a, b, c, d, e, f, g, h] = state as unknown as [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
    ]
    for (let i = 0; i < 64; i++) {
      const high =
        ((e >>> 6) | (e << 26)) ^
        ((e >>> 11) | (e << 21)) ^
        ((e >>> 25) | (e << 7))
      const one =
        (h + high + ((e & f) ^ (~e & g)) + constants[i]! + words[i]!) | 0
      const low =
        ((a >>> 2) | (a << 30)) ^
        ((a >>> 13) | (a << 19)) ^
        ((a >>> 22) | (a << 10))
      const two = (low + ((a & b) ^ (a & c) ^ (b & c))) | 0
      h = g
      g = f
      f = e
      e = (d + one) | 0
      d = c
      c = b
      b = a
      a = (one + two) | 0
    }
    ;[a, b, c, d, e, f, g, h].forEach((value, i) => {
      state[i] = state[i]! + value
    })
  }

  const whole = data.length - (data.length % 64)
  const view = new DataView(data.buffer, data.byteOffset, data.length)
  for (let at = 0; at < whole; at += 64) run(view, at)

  const rest = data.subarray(whole)
  const end = new Uint8Array(rest.length < 56 ? 64 : 128)
  end.set(rest)
  end[rest.length] = 0x80
  const tail = new DataView(end.buffer)
  tail.setBigUint64(end.length - 8, BigInt(data.length) * 8n)
  for (let at = 0; at < end.length; at += 64) run(tail, at)
  return Array.from(state, (word) =>
    (word >>> 0).toString(16).padStart(8, "0")
  ).join("")
}

/** The same with the browser's own, which is much quicker. */
export async function hashOf(data: Uint8Array<ArrayBuffer>): Promise<string> {
  // Only pages that a browser trusts have it.
  if (!globalThis.crypto?.subtle) return sha256(data)
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", data))
  return Array.from(hash, (n) => n.toString(16).padStart(2, "0")).join("")
}
