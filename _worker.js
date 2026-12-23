export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(req);

    const cors = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Allow-Methods": "POST,OPTIONS",
      "Content-Type": "application/json"
    };
    if (req.method === "OPTIONS") return new Response(null, { headers: cors });

    const body = await req.json().catch(() => ({}));
    const key = env.PI_API_KEY || env["PI-API-KEY"] || env.PI_API;
    const pi = (path, data) => fetch("https://api.minepi.com" + path, {
      method: "POST",
      headers: { "Authorization": "Key " + key, "Content-Type": "application/json" },
      body: JSON.stringify(data || {})
    });

    try {
      if (url.pathname === "/api/approve" || url.pathname === "/api/complete") {
        const action = url.pathname.endsWith("approve") ? "approve" : "complete";
        const r = await pi(`/v2/payments/${body.paymentId}/${action}`,
          action === "complete" ? { txid: body.txid } : {});
        return new Response(await r.text(), { status: r.status, headers: cors });
      }

      if (url.pathname === "/api/payout") {
        // Verify the Pi user from their access token, never trust a uid from the browser
        const meRes = await fetch("https://api.minepi.com/v2/me", {
          headers: { "Authorization": "Bearer " + body.accessToken }
        });
        if (!meRes.ok) throw new Error("Pi login verification failed");
        const me = await meRes.json();

        const amount = Math.min(Number(body.amount) || 0.01, 0.1); // test cap
        const createRes = await pi("/v2/payments", {
          payment: {
            amount,
            memo: "Small Paper payout",
            metadata: { type: "payout" },
            uid: me.uid
          }
        });
        const payment = await createRes.json();
        if (!createRes.ok) throw new Error("Create payment: " + JSON.stringify(payment));

        try {
          const txid = await submitPiPayment(env, payment.to_address, amount, payment.identifier);
          const doneRes = await pi(`/v2/payments/${payment.identifier}/complete`, { txid });
          const done = await doneRes.json();
          if (!doneRes.ok) throw new Error("Complete: " + JSON.stringify(done));
          return new Response(JSON.stringify({ ok: true, txid, payment: done }), { headers: cors });
        } catch (e) {
          await pi(`/v2/payments/${payment.identifier}/cancel`, {}).catch(() => {});
          throw e;
        }
      }

      return new Response(JSON.stringify({ error: "not found" }), { status: 404, headers: cors });
    } catch (e) {
      return new Response(JSON.stringify({ error: String(e.message || e) }), { status: 500, headers: cors });
    }
  }
};

async function submitPiPayment(env, destination, amount, memo) {
  const mainnet = env.PI_NETWORK === "mainnet";
  const horizon = mainnet ? "https://api.mainnet.minepi.com" : "https://api.testnet.minepi.com";
  const passphrase = mainnet ? "Pi Network" : "Pi Testnet";

  const seed = strkeyDecode(env.PI_WALLET_SECRET.trim());
  const pkcs8 = concat(hex("302e020100300506032b657004220420"), seed);
  const priv = await crypto.subtle.importKey("pkcs8", pkcs8, { name: "Ed25519" }, true, ["sign"]);
  const jwk = await crypto.subtle.exportKey("jwk", priv);
  const pub = b64urlDecode(jwk.x);

  const acctRes = await fetch(`${horizon}/accounts/${strkeyEncode(48, pub)}`);
  if (!acctRes.ok) throw new Error("App wallet not found on " + passphrase);
  const acct = await acctRes.json();
  const seq = BigInt(acct.sequence) + 1n;

  const tx = concat(
    u32(0), pub,                       // source account
    u32(100000),                       // fee: 0.01 Pi
    i64(seq),
    u32(0),                            // preconditions: none
    u32(1), xdrString(memo),           // memo text = payment identifier
    u32(1),                            // 1 operation
    u32(0),                            // no operation source
    u32(1),                            // payment operation
    u32(0), strkeyDecode(destination),  // destination
    u32(0),                            // native asset
    i64(BigInt(Math.round(amount * 10000000))),
    u32(0),                            // tx ext
    u32(0)                             // envelope ext placeholder removed below
  ).slice(0, -4);

  const networkId = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(passphrase)));
  const payload = concat(networkId, u32(2), tx);
  const sig = new Uint8Array(await crypto.subtle.sign("Ed25519", priv, payload));

  const envelope = concat(u32(2), tx, u32(1), pub.slice(-4), u32(sig.length), pad4(sig));
  const form = new URLSearchParams({ tx: btoa(String.fromCharCode(...envelope)) });
  const r = await fetch(horizon + "/transactions", { method: "POST", body: form });
  const result = await r.json();
  if (!r.ok) throw new Error("Horizon: " + JSON.stringify(result.extras || result));
  return result.hash;
}

function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
function u32(n) { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n); return b; }
function i64(n) { const b = new Uint8Array(8); new DataView(b.buffer).setBigInt64(0, n); return b; }
function hex(s) { return Uint8Array.from(s.match(/../g), h => parseInt(h, 16)); }
function pad4(b) { const p = (4 - b.length % 4) % 4; return p ? concat(b, new Uint8Array(p)) : b; }
function xdrString(s) { const b = new TextEncoder().encode(s); return concat(u32(b.length), pad4(b)); }
function b64urlDecode(s) {
  s = s.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(s + "=".repeat((4 - s.length % 4) % 4)), c => c.charCodeAt(0));
}
function strkeyDecode(s) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0, value = 0; const out = [];
  for (const c of s.trim().toUpperCase()) {
    value = (value << 5) | alphabet.indexOf(c); bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return new Uint8Array(out.slice(1, -2)); // strip version byte and CRC16
}
function strkeyEncode(version, payload) {
  const data = concat(new Uint8Array([version]), payload);
  let crc = 0;
  for (const byte of data) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) : (crc << 1);
    crc &= 0xffff;
  }
  const full = concat(data, new Uint8Array([crc & 255, crc >> 8]));
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0, value = 0, out = "";
  for (const byte of full) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += alphabet[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += alphabet[(value << (5 - bits)) & 31];
  return out;
}
