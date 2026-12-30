export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(req);
    const cors = {"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"Content-Type","Access-Control-Allow-Methods":"POST,OPTIONS","Content-Type":"application/json"};
    if (req.method === "OPTIONS") return new Response(null,{headers:cors});
    const body = await req.json().catch(()=>({}));
    const id = body.paymentId;
    let path = "";
    if (url.pathname === "/api/approve") path = `/v2/payments/${id}/approve`;
    else if (url.pathname === "/api/complete") path = `/v2/payments/${id}/complete`;
    else return new Response(JSON.stringify({error:"not found"}),{status:404,headers:cors});
    const key = body.network === "mainnet"
      ? env.PI_API_KEY_MAINNET
      : (env.PI_API_KEY || env.PI_API || env.PI_SECRET_KEY);
    if (!key) return new Response(JSON.stringify({error:"missing api key for "+(body.network||"testnet")}),{status:500,headers:cors});
    const r = await fetch("https://api.minepi.com"+path,{
      method:"POST",
      headers:{"Authorization":"Key "+key,"Content-Type":"application/json"},
      body: url.pathname==="/api/complete" ? JSON.stringify({txid:body.txid}) : "{}"
    });
    return new Response(await r.text(),{status:r.status,headers:cors});
  }
}
