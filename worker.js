// build
export default {
  async fetch(req, env) {
    const cors = {"Access-Control-Allow-Origin":"*","Access-Control-Allow-Methods":"POST,OPTIONS","Access-Control-Allow-Headers":"Content-Type","Content-Type":"application/json"};
    if (req.method === "OPTIONS") return new Response(null,{headers:cors});
    const url = new URL(req.url);
    const body = await req.json().catch(()=>({}));
    let path = "";
    if (url.pathname === "/approve") path = `/v2/payments/${body.paymentId}/approve`;
    else if (url.pathname === "/complete") path = `/v2/payments/${body.paymentId}/complete`;
    else return new Response(JSON.stringify({error:"not found"}),{status:404,headers:cors});
    const r = await fetch("https://api.minepi.com"+path, {
      method:"POST",
      headers:{"Authorization":"Key "+env.PI_API_KEY,"Content-Type":"application/json"},
      body: url.pathname==="/complete" ? JSON.stringify({txid:body.txid}) : "{}"
    });
    return new Response(await r.text(),{status:r.status,headers:cors});
  }
}
