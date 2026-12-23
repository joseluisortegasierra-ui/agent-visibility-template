/**
 * Signed receipts: an Ed25519 compact JWS over the receipt id (hash of the
 * contribution), its date, Owner and state. It proves who issued the receipt
 * and when they say they did; it does not prove that the contribution is true
 * nor that an Owner incorporated it.
 */
import published from "../config/receipt-keys.json" with { type: "json" };

export const RECEIPT_ISSUER = "jlosic-a2a-federation";
export const RECEIPT_CLAIM = "jlosic-signed-receipt/1.0";
export const PUBLISHED_KEYS = published.keys;
const HASHED_FIELDS = ["ownerKey", "ownerName", "summary", "citations", "recognition", "evidenceState"];

const encoder = new TextEncoder();
const toBase64Url = (bytes) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromBase64Url = (value) =>
  Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/")), (char) => char.charCodeAt(0));
const encodeJson = (value) => toBase64Url(encoder.encode(JSON.stringify(value)));
const decodeJson = (value) => JSON.parse(new TextDecoder().decode(fromBase64Url(value)));

export async function receiptId(receipt) {
  const payload = Object.fromEntries(HASHED_FIELDS.map((field) => [field, receipt[field]]));
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(JSON.stringify(payload)));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function signingJwk(env) {
  if (!env?.RECEIPT_SIGNING_KEY) return null;
  const { kty, crv, x, d, kid } = JSON.parse(env.RECEIPT_SIGNING_KEY);
  if (kty !== "OKP" || crv !== "Ed25519" || !x || !d || !kid) throw new Error("invalid-receipt-signing-key");
  return { kty, crv, x, d, kid };
}

/** Public keys only. Retired keys stay in the committed file so old receipts still verify. */
export function receiptKeys(env) {
  let current = null;
  try { current = signingJwk(env); } catch { /* reported by receiptSigningStatus */ }
  if (!current || PUBLISHED_KEYS.some((key) => key.kid === current.kid)) return { keys: [...PUBLISHED_KEYS] };
  const { kty, crv, x, kid } = current;
  return { keys: [...PUBLISHED_KEYS, { kty, crv, x, kid, alg: "EdDSA", use: "sig" }] };
}

/** Returns null when no key is bound: an unsigned receipt must never look signed. */
export async function signReceipt(env, { id, receivedAt, ownerKey, state }) {
  const jwk = signingJwk(env);
  if (!jwk) return null;
  const { kid, ...material } = jwk;
  const key = await crypto.subtle.importKey("jwk", material, { name: "Ed25519" }, false, ["sign"]);
  const input = `${encodeJson({ alg: "EdDSA", typ: "JWT", kid })}.${encodeJson({
    iss: RECEIPT_ISSUER, claim: RECEIPT_CLAIM, id, receivedAt, ownerKey, state,
  })}`;
  const signature = await crypto.subtle.sign("Ed25519", key, encoder.encode(input));
  return `${input}.${toBase64Url(new Uint8Array(signature))}`;
}

/** Offline check: needs only the receipt and a public key obtained beforehand. */
export async function verifyReceipt(receipt, keys = PUBLISHED_KEYS) {
  const errors = [];
  try {
    if ((await receiptId(receipt)) !== receipt.id) errors.push("content-does-not-match-id");
    if (typeof receipt.signature !== "string") return { ok: false, errors: [...errors, "unsigned"] };
    const parts = receipt.signature.split(".");
    if (parts.length !== 3) return { ok: false, errors: [...errors, "malformed-signature"] };
    const header = decodeJson(parts[0]);
    const jwk = keys.find((key) => key.kid === header.kid);
    if (header.alg !== "EdDSA" || !jwk) return { ok: false, errors: [...errors, "unknown-key"] };
    const key = await crypto.subtle.importKey(
      "jwk", { kty: jwk.kty, crv: jwk.crv, x: jwk.x }, { name: "Ed25519" }, false, ["verify"],
    );
    const valid = await crypto.subtle.verify(
      "Ed25519", key, fromBase64Url(parts[2]), encoder.encode(`${parts[0]}.${parts[1]}`),
    );
    if (!valid) return { ok: false, errors: [...errors, "invalid-signature"] };
    const claim = decodeJson(parts[1]);
    if (claim.iss !== RECEIPT_ISSUER || claim.claim !== RECEIPT_CLAIM) errors.push("unexpected-claim");
    for (const field of ["id", "receivedAt", "ownerKey"]) {
      if (claim[field] !== receipt[field]) errors.push(`${field}-does-not-match-signature`);
    }
    if (claim.state !== receipt.driveDelivery?.state) errors.push("state-does-not-match-signature");
    return { ok: errors.length === 0, errors, claim, kid: jwk.kid };
  } catch {
    return { ok: false, errors: [...errors, "malformed-receipt"] };
  }
}

export async function receiptSigningStatus(env) {
  try {
    const jwk = signingJwk(env);
    if (!jwk) return { status: "missing" };
    const sample = { ownerKey: "probe", ownerName: "", summary: "", citations: [], recognition: "", evidenceState: "" };
    const receipt = { ...sample, id: await receiptId(sample), receivedAt: "probe", driveDelivery: { state: "probe" } };
    receipt.signature = await signReceipt(env, { ...receipt, state: "probe" });
    // Checked against the committed keys, which are the ones third parties pin.
    const check = await verifyReceipt(receipt, PUBLISHED_KEYS);
    return { status: check.ok ? "active" : "key-not-published", kid: jwk.kid };
  } catch { return { status: "invalid-key" }; }
}
