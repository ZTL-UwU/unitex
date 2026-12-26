import { loadSample, type Sample } from "../../samples/drawn/load.ts"

const files = import.meta.glob<string>(
  "../../samples/drawn/*.{bin,fonts,pdf}",
  {
    query: "?url&no-inline",
    import: "default",
    eager: true,
  }
)

/** The recorded documents, for tests in a browser. */
export const sampleNames = Object.keys(files).flatMap(
  (path) => /([^/]+)\.bin$/.exec(path)?.[1] ?? []
)

export const fetchSample = (name: string): Promise<Sample> =>
  loadSample(async (ending) => {
    const response = await fetch(
      files[`../../samples/drawn/${name}.${ending}`]!
    )
    return new Uint8Array(await response.arrayBuffer())
  })
