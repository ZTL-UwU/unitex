import fs from "node:fs"; const r=JSON.parse(fs.readFileSync(process.argv[2]))
console.log(r.length,"done",r.filter(x=>x.ok).length,"ok",r.filter(x=>x.skip).map(x=>x.name).join())
for(const x of r.filter(x=>!x.ok)){const t=x.text.replace(/\s+at .*(\n|$)/g,"\n");const i=t.indexOf("panicked");console.log("--",x.suite,x.name,x.code,x.s,"\n   ",(i<0?t.slice(-300):t.slice(i,i+350)).replace(/\n+/g," | "))}
