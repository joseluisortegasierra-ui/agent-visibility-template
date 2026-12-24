import test from "node:test";
import assert from "node:assert/strict";
import worker, { MAX_BYTES, check, parseTask, verify } from "../src/index.mjs";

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
  const hop = async () => new Response(null, { status: 302, headers: { location: "https://169.254.169.254/x" } });
  await assert.rejects(check({ url: "https://example.org/" }, env, hop));
});
test("la clave privada no sale y los errores son claros", async () => {
  const key = await (await worker.fetch(new Request("https://s/key"), env)).json();
  assert.deepEqual(Object.keys(key).sort(), ["crv", "kty", "x"]);
  const bad = await worker.fetch(new Request("https://s/", { method: "POST", body: '{"task":"hola"}' }), env);
  assert.equal(bad.status, 400);
});
