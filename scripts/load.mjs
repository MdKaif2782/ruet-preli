import fs from 'node:fs'
const base = process.argv[2]
const fx = JSON.parse(fs.readFileSync(new URL('../specs/Night_Watch_Night_0.json', import.meta.url),'utf8'))
const times = []
async function post(e){ const t=performance.now(); const r=await fetch(base+'/decide',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(e)}); await r.json(); times.push(performance.now()-t); return r.status }
async function night(){
  const sid='load-'+crypto.randomUUID()
  const start=structuredClone(fx.deliveries[0].event); start.session_id=sid; start.config.rules=structuredClone(fx.deliveries[4].event.rules)
  await post(start)
  const tpl=fx.deliveries[5].event
  for (let wave=0; wave<3; wave++){
    const evs=[...Array(30)].map((_,i)=>{const seq=2+wave*30+i; const m=String(Math.floor(seq/60)).padStart(2,'0'), s=String(seq%60).padStart(2,'0'); return {...structuredClone(tpl),session_id:sid,seq,amount:1000,ts:`2026-12-10T23:${m}:${s}+06:00`,received_at:`2026-12-10T23:${m}:${s}+06:00`}})
    evs.sort(()=>Math.random()-0.5)
    await Promise.all(evs.map(post))
  }
}
await Promise.all([night(),night(),night()])
times.sort((a,b)=>a-b); const q=p=>times[Math.min(times.length-1,Math.floor(p*times.length))].toFixed(0)
console.log(JSON.stringify({requests:times.length,p50:q(.5),p90:q(.9),p95:q(.95),p99:q(.99),max:times.at(-1).toFixed(0)}))
