// prints WASI calls that fail
export const traced = (imports, on) => on ? Object.fromEntries(Object.entries(imports).map(([k, f]) => [k, (...a) => { const r = f(...a); if (on > 1 || (r && r !== 44)) console.error("wasi", k, a.join(), "=", r); return r }])) : imports
