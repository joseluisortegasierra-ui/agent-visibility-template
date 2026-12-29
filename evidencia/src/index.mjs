// Comprueba si una cita aparece en una página pública y firma el resultado.
export const MAX_BYTES = 2_000_000;
const MAX_REDIRECTS = 4;
const TIMEOUT_MS = 10_000;
const USER_AGENT = "JLOSIC-Evidence/1.0 (single page check on request)";

const HELP = {
  service: "JLOSIC evidence check",
  what: "Give a public URL and, optionally, a quote. Returns whether the quote is on that page, the SHA-256 of the bytes received, the time, and a signed receipt.",
  how: 'POST / {"task":"https://example.com \\"Example Domain\\""} or {"url":"...","quote":"..."}',
  free_trial: "POST / is free, with a small limit shared by everyone.",
  paid: "POST /paid costs 21 sats (L402): the first call returns 402 with a Lightning invoice; pay it and repeat the same call within 15 minutes with Authorization: L402 <token>:<preimage>. The page is read after you pay, and an unreachable page still counts.",
  verify: "POST /verify with the receipt (free). Public key: GET /key",
  limits: "One page, first 2 MB, no JavaScript, no login, no paywall bypass. PDF and other binaries: hash only.",
  not_proven: "A receipt proves what this service received at that time. It does not prove that the page is true or who wrote it.",
};

class InputError extends Error {}
class RedirectError extends Error {}

export function checkUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new InputError("Send one valid https URL."); }
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (url.protocol !== "https:" || url.username || url.password || url.port)
    throw new InputError("Only plain https URLs, without credentials or custom ports.");
  if (host.startsWith("[") || /^[\d.]+$/.test(host) || !host.includes(".") ||
      /(^|\.)(localhost|local|internal|lan|home|corp|test|invalid|onion|arpa)$/.test(host))
    throw new InputError("Only public host names.");
  url.hash = "";
  return url;
}

export function parseTask(body) {
  let input = body;
  if (typeof body?.task === "string") {
    const text = body.task.trim();
    if (text.startsWith("{")) {
      try { input = JSON.parse(text); } catch { throw new InputError("The task is not valid JSON."); }
    } else {
      const url = text.match(/https:\/\/[^\s"“”«»<>]+/)?.[0]?.replace(/[),.;]+$/, "");
      const rest = url ? text.replace(url, " ") : text;
      const m = rest.match(/"([^"]+)"|“([^”]+)”|«([^»]+)»/);
      input = { url, quote: m?.[1] ?? m?.[2] ?? m?.[3] };
    }
  }
  if (typeof input?.url !== "string") throw new InputError("Send one https URL in the task.");
  const quote = input.quote == null ? null : String(input.quote).trim();
  if (quote !== null && (quote.length < 8 || quote.length > 1000))
    throw new InputError("The quote must have between 8 and 1000 characters.");
  return { url: checkUrl(input.url).href, quote };
}

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…",
  lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", laquo: "«", raquo: "»", aacute: "á", eacute: "é", iacute: "í",
  oacute: "ó", uacute: "ú", ntilde: "ñ", uuml: "ü", ccedil: "ç", iquest: "¿", iexcl: "¡", euro: "€" };
const decodeEntities = (s) => s.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (all, e) => {
  if (e[0] !== "#") return ENTITIES[e] ?? all;
  const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
  return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : all;
});

export function htmlToText(html) {
  return decodeEntities(html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<\/?(?:a|abbr|b|bdi|cite|code|em|i|mark|q|s|small|span|strong|sub|sup|time|u|wbr)\b[^>]*>/gi, "")
    .replace(/<[^>]+>/g, " "));
}
export const normalise = (s) => s.normalize("NFC").replace(/[\u00ad\u200b-\u200d\ufeff]/g, "")
  .replace(/[‘’‛]/g, "'").replace(/[“”„«»]/g, '"').replace(/[‐‑]/g, "-").replace(/\s+/g, " ").trim();

export function findQuote(text, quote) {
  const page = normalise(text), wanted = normalise(quote);
  if (page.includes(wanted)) return "found";
  return page.toLowerCase().includes(wanted.toLowerCase()) ? "found_ignoring_case" : "not_found";
}

async function readLimited(response) {
  const chunks = []; let size = 0, truncated = false;
  const reader = response.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    if (size + value.length > MAX_BYTES) {
      chunks.push(value.subarray(0, MAX_BYTES - size)); size = MAX_BYTES; truncated = true;
      await reader.cancel(); break;
    }
    chunks.push(value); size += value.length;
  }
  const bytes = new Uint8Array(size); let at = 0;
  for (const c of chunks) { bytes.set(c, at); at += c.length; }
  return { bytes, truncated };
}

async function fetchPage(start, fetcher) {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  let url = checkUrl(start);
  for (let hop = 0; ; hop++) {
    const response = await fetcher(url.href, { redirect: "manual", signal,
      headers: { "user-agent": USER_AGENT, accept: "text/html,text/plain;q=0.9,*/*;q=0.5" } });
    const location = response.headers.get("location");
    if (response.status < 300 || response.status > 399 || !location)
      return { url: url.href, response, ...(await readLimited(response)) };
    await response.body?.cancel();
    if (hop >= MAX_REDIRECTS) throw new Error("too many redirects");
    // Un destino no permitido no es un error de quien pide: se informa en el recibo, porque puede haber pagado ya.
    try { url = checkUrl(new URL(location, url).href); }
    catch { throw new RedirectError("The page redirects to an address this service does not read (only https public hosts)."); }
  }
}

const hex = (buffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, "0")).join("");
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(",")}}`;
  return JSON.stringify(value);
}
const publicJwk = (jwk) => ({ kty: jwk.kty, crv: jwk.crv, x: jwk.x });

export async function sign(receipt, jwk) {
  const key = await crypto.subtle.importKey("jwk", { kty: jwk.kty, crv: jwk.crv, x: jwk.x, d: jwk.d }, "Ed25519", false, ["sign"]);
  const bytes = await crypto.subtle.sign("Ed25519", key, new TextEncoder().encode(canonical(receipt)));
  return { ...receipt, signature: btoa(String.fromCharCode(...new Uint8Array(bytes))) };
}
export async function verify(signed, jwk) {
  try {
    const { signature, ...receipt } = signed;
    const key = await crypto.subtle.importKey("jwk", publicJwk(jwk), "Ed25519", false, ["verify"]);
    return await crypto.subtle.verify("Ed25519", key, Uint8Array.from(atob(signature), (c) => c.charCodeAt(0)),
      new TextEncoder().encode(canonical(receipt)));
  } catch { return false; }
}

export async function check(input, env, fetcher = fetch, now = new Date()) {
  const { url, quote } = parseTask(input);
  const receipt = { type: "jlosic-evidence/1.0", requested_url: url, checked_at: now.toISOString() };
  try {
    const page = await fetchPage(url, fetcher);
    const type = page.response.headers.get("content-type") ?? "";
    const isText = /^(text\/|application\/(json|xml|xhtml\+xml|ld\+json))/i.test(type);
    Object.assign(receipt, { reached: true, final_url: page.url, http_status: page.response.status,
      content_type: type || null, last_modified: page.response.headers.get("last-modified"),
      bytes: page.bytes.length, truncated: page.truncated,
      sha256: hex(await crypto.subtle.digest("SHA-256", page.bytes)) });
    let text = null;
    if (isText) {
      const head = new TextDecoder("latin1").decode(page.bytes.subarray(0, 2048));
      const charset = (type.match(/charset="?([\w-]+)/i) ?? head.match(/<meta[^>]+charset=["']?([\w-]+)/i))?.[1] ?? "utf-8";
      let decoder; try { decoder = new TextDecoder(charset); } catch { decoder = new TextDecoder(); }
      const raw = decoder.decode(page.bytes);
      text = /html/i.test(type) ? htmlToText(raw) : raw;
      receipt.title = /html/i.test(type) ? normalise(decodeEntities(raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "")).slice(0, 300) || null : null;
    }
    if (quote !== null) {
      receipt.quote = quote;
      let result = "not_checkable", note = null;
      if (page.response.status !== 200) note = "The page did not answer 200, so the quote was not checked.";
      else if (text === null) note = "This is not a text page. Only its hash was recorded.";
      else {
        result = findQuote(text, quote);
        if (result === "not_found") {
          note = "Not in the text received. It may be loaded by JavaScript, behind a login, or reworded.";
          if (page.truncated) { result = "inconclusive"; note = "Not in the first 2 MB. The rest was not read."; }
        }
      }
      Object.assign(receipt, { quote_result: result, note });
    }
  } catch (error) {
    if (error instanceof InputError) throw error;
    Object.assign(receipt, { reached: false, quote_result: quote === null ? null : "not_checkable",
      note: error instanceof RedirectError ? error.message
        : error?.name === "TimeoutError" ? "The page did not answer in 10 seconds." : "The page could not be read." });
  }
  return sign(receipt, JSON.parse(env.SIGNING_JWK));
}

// Cobro L402 sin estado: el token firmado liga la factura con la petición exacta.
export const PRICE_SATS = 21;
const TOKEN_MS = 15 * 60_000;
const b64url = (s) => btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const digest = async (text) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));

const ALPHABET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
export function readInvoice(invoice) {
  const text = invoice.toLowerCase(), split = text.lastIndexOf("1");
  const amount = text.slice(0, split).match(/^lnbc(\d+)([munp])$/);
  const data = [...text.slice(split + 1)].map((c) => ALPHABET.indexOf(c));
  if (!amount || data.includes(-1)) throw new Error("unreadable invoice");
  const msats = Number(amount[1]) * { m: 1e8, u: 1e5, n: 100, p: 0.1 }[amount[2]];
  const end = data.length - 6 - 104;
  for (let i = 7; i + 3 <= end;) {
    const size = data[i + 1] * 32 + data[i + 2];
    if (data[i] === 1 && size === 52) {
      const bits = data.slice(i + 3, i + 55).map((n) => n.toString(2).padStart(5, "0")).join("");
      return { msats, hash: bits.slice(0, 256).match(/.{8}/g).map((b) => parseInt(b, 2).toString(16).padStart(2, "0")).join("") };
    }
    i += 3 + size;
  }
  throw new Error("invoice without payment hash");
}

async function createInvoice(env, fetcher) {
  const get = async (url) => {
    const response = await fetcher(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok) throw new Error("payment service error");
    return response.json();
  };
  const { callback } = await get(env.LNURL);
  const url = new URL(callback);
  if (url.origin !== new URL(env.LNURL).origin) throw new Error("payment service changed domain");
  url.searchParams.set("amount", String(PRICE_SATS * 1000));
  const { pr } = await get(url.href);
  const read = readInvoice(pr);
  if (read.msats !== PRICE_SATS * 1000) throw new Error("wrong invoice amount");
  return { invoice: pr, hash: read.hash };
}

export async function paid(body, authorization, env, { fetcher = fetch, now = new Date() } = {}) {
  const jwk = JSON.parse(env.SIGNING_JWK);
  const task = parseTask(body);
  const taskHash = await digest(canonical(task));
  if (authorization) {
    const [, token, preimage] = authorization.match(/^L402 ([\w-]+):([\da-f]{64})$/i) ?? [];
    let claim; try { claim = JSON.parse(atob(token.replace(/-/g, "+").replace(/_/g, "/"))); } catch { claim = null; }
    if (!claim || claim.type !== "l402" || !(await verify(claim, jwk))) return json({ error: "Invalid L402 credential." }, 401);
    if (claim.task !== taskHash) return json({ error: "This payment belongs to a different request." }, 401);
    if (now.getTime() > claim.expires) return json({ error: "This credential has expired." }, 401);
    const bytes = Uint8Array.from(preimage.match(/../g), (b) => parseInt(b, 16));
    if (hex(await crypto.subtle.digest("SHA-256", bytes)) !== claim.hash) return json({ error: "The preimage does not match the invoice." }, 401);
    return json(await check(task, env, fetcher, now));
  }
  let bill; try { bill = await createInvoice(env, fetcher); }
  catch { return json({ error: "Payments are not available now. Nothing was charged." }, 503); }
  const claim = await sign({ type: "l402", hash: bill.hash, task: taskHash, expires: now.getTime() + TOKEN_MS }, jwk);
  const token = b64url(JSON.stringify(claim));
  return json({ price_sats: PRICE_SATS, invoice: bill.invoice, macaroon: token,
    next: "Pay the invoice, then repeat this call with Authorization: L402 <macaroon>:<preimage>" }, 402,
    { "www-authenticate": `L402 macaroon="${token}", invoice="${bill.invoice}"` });
}

const json = (data, status = 200, extra = {}) => new Response(JSON.stringify(data, null, 2), { status,
  headers: { ...extra, "access-control-expose-headers": "WWW-Authenticate", "content-type": "application/json; charset=utf-8", "access-control-allow-origin": "*", "cache-control": "no-store" } });

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (request.method === "GET" && path === "/") return json(HELP);
    // Prueba pública de que el dominio es nuestro, para el directorio 402index.
    if (path === "/.well-known/402index-verify.txt") return new Response("32af83f0471051ab84e9b6b07c652423615af0e3473b4944a776930d3e54d323");
    if (request.method === "GET" && path === "/key") return json(publicJwk(JSON.parse(env.SIGNING_JWK)));
    if (request.method !== "POST" || !["/", "/paid", "/verify"].includes(path)) return json({ error: "Not found. GET / explains the service." }, 404);
    const limit = path === "/paid" ? env.LIMIT_PAID : env.LIMIT;
    if (limit) {
      // Quien ya tiene credencial no comparte cupo con quien solo pide facturas.
      const token = path === "/paid" ? request.headers.get("authorization")?.match(/^L402 ([\w-]+):/i)?.[1] : null;
      const { success } = await limit.limit({ key: token ? await digest(token) : path });
      if (!success) return json({ error: "Too many requests. Try again in a minute." }, 429);
    }
    const raw = await request.text();
    if (raw.length > 20_000) return json({ error: "Request too large." }, 413);
    let body; try { body = JSON.parse(raw); } catch { return json({ error: "Send JSON." }, 400); }
    if (path === "/verify") return json({ valid: await verify(body, JSON.parse(env.SIGNING_JWK)) });
    try { return path === "/paid" ? await paid(body, request.headers.get("authorization"), env) : json(await check(body, env)); }
    catch (error) {
      if (error instanceof InputError) return json({ error: error.message, help: HELP.how }, 400);
      return json({ error: "Internal error." }, 500);
    }
  },
};
