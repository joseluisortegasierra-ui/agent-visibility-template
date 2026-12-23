import test from "node:test";
import assert from "node:assert/strict";
import { handleRequest } from "../src/federation.mjs";
import { PUBLISHED_KEYS, receiptId, receiptKeys, receiptSigningStatus, verifyReceipt } from "../src/receipt-signature.mjs";

async function newKey(kid) {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const { kty, crv, x, d } = await crypto.subtle.exportKey("jwk", pair.privateKey);
  return JSON.stringify({ kty, crv, x, d, kid });
}

function kv() {
  const values = new Map();
  return {
    get: async (key, type) => { const v = values.get(key) ?? null; return v && type === "json" ? JSON.parse(v) : v; },
    put: async (key, value) => { values.set(key, value); },
    list: async () => ({ keys: [] }),
  };
}

const call = (env, path, body) => handleRequest(new Request(`https://federation.example${path}`, body && {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
}), env);
const contribution = { ownerKey: "plazos", summary: "Aportación pública de prueba.", citations: ["https://example.com/"] };

test("an outsider verifies a receipt with only the public key, and detects every alteration", async () => {
  const env = { FEDERATION_KV: kv(), RECEIPT_SIGNING_KEY: await newKey("test") };
  const receipt = await (await call(env, "/federation/contribute", contribution)).json();
  const { keys } = await (await call(env, "/.well-known/jwks.json")).json();
  assert.ok(keys.every((key) => !("d" in key)));
  assert.equal((await verifyReceipt(receipt, keys)).ok, true);

  const forged = { ...receipt, summary: "Nunca recibido." };
  forged.id = await receiptId(forged);
  for (const altered of [
    { ...receipt, summary: "Otro texto." },
    { ...receipt, receivedAt: "2020-01-01T00:00:00.000Z" },
    { ...receipt, ownerKey: "libros" },
    { ...receipt, driveDelivery: { ...receipt.driveDelivery, state: "imported" } },
    { ...receipt, signature: null },
    { ...receipt, signature: `${receipt.signature.slice(0, -8)}AAAAAAAA` },
    forged,
  ]) assert.equal((await verifyReceipt(altered, keys)).ok, false);

  const task = await (await call(env, `/tasks/${receipt.id}`)).json();
  assert.equal(task.metadata.signature, receipt.signature);
});

test("a receipt signed with somebody else's key under the same kid is rejected", async () => {
  const mine = { FEDERATION_KV: kv(), RECEIPT_SIGNING_KEY: await newKey("same") };
  const theirs = { FEDERATION_KV: kv(), RECEIPT_SIGNING_KEY: await newKey("same") };
  const receipt = await (await call(theirs, "/federation/contribute", contribution)).json();
  assert.deepEqual((await verifyReceipt(receipt, receiptKeys(mine).keys)).errors, ["invalid-signature"]);
});

test("missing, broken or unpublished signing keys are reported, never disguised", async () => {
  const env = { FEDERATION_KV: kv() };
  const receipt = await (await call(env, "/federation/contribute", contribution)).json();
  assert.equal(receipt.signature, null);
  assert.deepEqual((await verifyReceipt(receipt)).errors, ["unsigned"]);
  assert.equal((await receiptSigningStatus(env)).status, "missing");
  assert.equal((await receiptSigningStatus({ RECEIPT_SIGNING_KEY: "{" })).status, "invalid-key");
  assert.equal((await receiptSigningStatus({ RECEIPT_SIGNING_KEY: await newKey("new") })).status, "key-not-published");
  assert.ok(PUBLISHED_KEYS.length && PUBLISHED_KEYS.every((key) => key.kid && !("d" in key)));
});

test("an external agent is not verified by claiming it or by carrying unchecked signatures", async (t) => {
  const url = "https://registry.example/agents.json";
  t.mock.method(globalThis, "fetch", async () => Response.json({ agents: [
    { name: "Se declara", verified: true, url: "https://a.example/" },
    { name: "Firma falsa", signatures: [{ signature: "x" }], url: "https://b.example/" },
  ] }));
  const env = { FEDERATION_KV: kv(), FEDERATION_SOURCES: JSON.stringify([{ id: "r", url }]) };
  const { results } = await (await call(env, "/.well-known/agents.json?limit=100")).json();
  const external = results.filter((agent) => agent.source === "r");
  assert.equal(external.length, 2);
  assert.ok(external.every((agent) => agent.verified === false));
});
