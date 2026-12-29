import test from "node:test";
import assert from "node:assert/strict";
import worker, { MAX_BYTES, PRICE_SATS, check, paid, parseTask, readInvoice, verify } from "../src/index.mjs";

const pair = await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]);
const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
const env = { SIGNING_JWK: JSON.stringify(jwk) };
const page = (body, init = {}) => async () => new Response(body, { headers: { "content-type": "text/html; charset=utf-8" }, ...init });
const HTML = "<title>Informe &amp; datos</title><script>frase secreta oculta</script><p>El <b>gasto</b> subió\n un 12&nbsp;%, dijo “la ministra”.</p>";

test("encuentra la cita y firma un recibo comprobable", async () => {
  const r = await check({ task: 'Check https://example.org/a. «subió un 12 %, dijo "la ministra"»' }, env, page(HTML));
  assert.equal(r.quote_result, "found"); assert.equal(r.title, "Informe & datos"); assert.equal(r.sha256.length, 64);
  assert.equal(await verify(r, jwk), true);
  assert.equal(await verify({ ...r, quote_result: "not_found" }, jwk), false);
});
test("no da por buena una cita inventada ni la que solo está en un script", async () => {
  for (const quote of ["el gasto bajó un 12 %", "frase secreta oculta"])
    assert.equal((await check({ url: "https://example.org/", quote }, env, page(HTML))).quote_result, "not_found");
});
test("distingue lo no comprobable", async () => {
  const q = { url: "https://example.org/", quote: "gasto subió un" };
  assert.equal((await check(q, env, page(HTML, { status: 403 }))).quote_result, "not_checkable");
  assert.equal((await check(q, env, page("%PDF", { headers: { "content-type": "application/pdf" } }))).quote_result, "not_checkable");
  const big = await check(q, env, page("x".repeat(MAX_BYTES + 5)));
  assert.equal(big.quote_result, "inconclusive"); assert.equal(big.bytes, MAX_BYTES);
  const down = await check(q, env, async () => { throw new Error("x"); });
  assert.equal(down.reached, false); assert.equal(await verify(down, jwk), true);
});
test("rechaza direcciones internas, también tras una redirección", async () => {
  for (const url of ["http://example.org/", "https://127.0.0.1/", "https://[::1]/", "https://localhost/", "https://a:b@example.org/", "https://example.org:8443/", "https://db.internal/"])
    assert.throws(() => parseTask({ url }), undefined, url);
  for (const location of ["https://169.254.169.254/x", "http://example.org/"]) {
    let calls = 0;
    const hop = async () => (calls++, new Response(null, { status: 302, headers: { location } }));
    const r = await check({ url: "https://example.org/", quote: "gasto subió un" }, env, hop);
    assert.equal(calls, 1, location); assert.equal(r.reached, false); assert.equal(r.quote_result, "not_checkable");
    assert.match(r.note, /redirects/); assert.equal(await verify(r, jwk), true);
  }
});
test("las facturas sin pagar no agotan el cupo de quien ya tiene credencial", async () => {
  const used = new Map();
  const LIMIT_PAID = { limit: async ({ key }) => (used.set(key, (used.get(key) ?? 0) + 1), { success: used.get(key) <= 1 }) };
  const post = (headers) => worker.fetch(new Request("https://s/paid", { method: "POST", headers, body: '{"task":"hola"}' }), { ...env, LIMIT_PAID });
  await post({}); assert.equal((await post({})).status, 429);
  assert.notEqual((await post({ authorization: `L402 abc:${"ab".repeat(32)}` })).status, 429);
});
test("la clave privada no sale y los errores son claros", async () => {
  const key = await (await worker.fetch(new Request("https://s/key"), env)).json();
  assert.deepEqual(Object.keys(key).sort(), ["crv", "kty", "x"]);
  const bad = await worker.fetch(new Request("https://s/", { method: "POST", body: '{"task":"hola"}' }), env);
  assert.equal(bad.status, 400);
});

// Factura simulada con la estructura real: importe, marca de tiempo, campo p (hash) y firma.
const A = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
function fakeInvoice(hash, amount = "210n") {
  const bits = [...hash.match(/../g)].map((h) => parseInt(h, 16).toString(2).padStart(8, "0")).join("").padEnd(260, "0");
  return `lnbc${amount}1${"q".repeat(7)}pp5${bits.match(/.{5}/g).map((b) => A[parseInt(b, 2)]).join("")}${"q".repeat(110)}`;
}
test("lee el importe y el hash de la factura de ejemplo de BOLT 11", () => {
  const r = readInvoice("lnbc2500u1pvjluezpp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdq5xysxxatsyp3k7enxv4jsxqzpuaztrnwngzn3kdzw5hydlzf03qdgm2hdq27cqv3agm2awhz5se903vruatfhq77w3ls4evs3ch9zw97j25emudupq63nyw24cg27h2rspfj9srp");
  assert.deepEqual(r, { msats: 250_000_000, hash: "0001020304050607080900010203040506070809000102030405060708090102" });
});
test("cobra antes de trabajar y liga el pago a la petición", async () => {
  const preimage = "ab".repeat(32);
  const hash = Buffer.from(await crypto.subtle.digest("SHA-256", Buffer.from(preimage, "hex"))).toString("hex");
  const e = { ...env, LNURL: "https://pay.example/lnurl" }; let reads = 0;
  const net = (amount) => async (url) => url.startsWith("https://pay.example/cb") ? Response.json({ pr: fakeInvoice(hash, amount) })
    : url === e.LNURL ? Response.json({ callback: "https://pay.example/cb" }) : (reads++, page(HTML)());
  const job = { url: "https://example.org/", quote: "gasto subió un" };
  const bill = await paid(job, null, e, { fetcher: net() });
  assert.equal(bill.status, 402); assert.equal(reads, 0);
  const { macaroon, price_sats } = await bill.json(); assert.equal(price_sats, PRICE_SATS);
  const go = (task, pre, now) => paid(task, `L402 ${macaroon}:${pre}`, e, { fetcher: net(), now });
  assert.equal((await go(job, "00".repeat(32))).status, 401);
  assert.equal((await go({ ...job, quote: "otra cita distinta" }, preimage)).status, 401);
  assert.equal((await go(job, preimage, new Date(Date.now() + 16 * 60_000))).status, 401);
  assert.equal(reads, 0);
  const done = await go(job, preimage); assert.equal(done.status, 200); assert.equal((await done.json()).quote_result, "found");
  assert.equal((await paid(job, null, e, { fetcher: net("2100n") })).status, 503);
  assert.equal((await paid(job, "L402 x:y", e, { fetcher: net() })).status, 401);
});
