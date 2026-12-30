/** The figures of the sample, by name. */
export function SamplePicture({ name }: { name: string }) {
  return (
    <svg
      viewBox={name === "map" ? "0 0 440 120" : "0 0 440 172"}
      role="img"
      aria-label={
        name === "map" ? "Map of the six stations" : "Three curves of salinity"
      }
      className="block w-full bg-white p-2.5 text-[10px]"
      fill="none"
      stroke="#111"
    >
      {name === "map" ? (
        <>
          <path d="M0 34C80 20 130 48 210 40S360 30 440 52M0 92C90 104 140 78 220 82S370 78 440 66" />
          {[40, 100, 165, 230, 300, 372].map((x, i) => (
            <circle key={x} cx={x} cy={62 + (i % 2) * 3} r="3" fill="#111" />
          ))}
        </>
      ) : (
        <>
          {name === "sal2" && (
            <>
              <path d="M150 12h130v138H150z" fill="#e4e4e4" stroke="none" />
              <text
                x="215"
                y="26"
                textAnchor="middle"
                fill="#111"
                stroke="none"
              >
                Ebb
              </text>
            </>
          )}
          <path d="M40 12V150H410" />
          <path d={wave(38, 72, 0.6)} />
          <path
            d={wave(name === "sal2" ? 30 : 34, 89, 0.3)}
            strokeDasharray="5 3"
          />
          <path
            d={wave(name === "sal2" ? 14 : 32, name === "sal2" ? 122 : 106, 0)}
            strokeDasharray="1.5 3"
          />
        </>
      )}
    </svg>
  )
}

function wave(height: number, middle: number, phase: number) {
  const points = Array.from({ length: 61 }, (_, i) => {
    const y = middle - height * Math.sin((i / 60) * 6.6 + phase)
    return `${40 + i * 6} ${y.toFixed(1)}`
  })
  return `M${points.join("L")}`
}
