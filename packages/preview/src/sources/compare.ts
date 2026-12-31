/** Compares two drawings of a page, for tests. */

/** How far the colours around a pixel are from each other. */
function contrast({ data, width }: ImageData, channel: number): number {
  let [least, most] = [255, 0]
  for (let row = -2; row <= 2; row++) {
    for (let column = -2; column <= 2; column++) {
      const near = data[channel + 4 * (row * width + column)]!
      least = Math.min(least, near)
      most = Math.max(most, near)
    }
  }
  return most - least
}

/**
 * The pixels of `a` whose colour is nowhere in `b` within one pixel of the same
 * place. Edges are blurred, so half of the contrast around them may be missing.
 * In a flat area, there is no such allowance, however light its colour is.
 */
const noise = 8
export function strays(a: ImageData, b: ImageData): string[] {
  const { width, height } = a
  const found: string[] = []
  for (let y = 2; y < height - 2; y++) {
    for (let x = 2; x < width - 2; x++) {
      const at = 4 * (y * width + x)
      for (let channel = at; channel < at + 3; channel++) {
        const value = a.data[channel]!
        // Nearly always so, and then there is no need to look around.
        if (Math.abs(value - b.data[channel]!) <= noise) continue
        let [least, most] = [255, 0]
        for (const row of [-width, 0, width]) {
          for (const column of [-1, 0, 1]) {
            const near = b.data[channel + 4 * (row + column)]!
            least = Math.min(least, near)
            most = Math.max(most, near)
          }
        }
        const far = Math.max(least - value, value - most)
        if (far <= noise) continue
        const edge = Math.max(contrast(a, channel), contrast(b, channel))
        if (far <= noise + edge / 2) continue
        found.push(`${x},${y}`)
        break
      }
    }
  }
  return found
}
