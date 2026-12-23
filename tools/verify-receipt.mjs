/**
 * Verify a JLOSIC receipt without asking JLOSIC's server.
 *   node tools/verify-receipt.mjs receipt.json [keys.json]
 * By default it uses the public keys committed in config/receipt-keys.json.
 */
import { readFileSync } from "node:fs";
import { PUBLISHED_KEYS, verifyReceipt } from "../src/receipt-signature.mjs";

const [receiptFile, keysFile] = process.argv.slice(2);
if (!receiptFile) {
  console.error("Uso: node tools/verify-receipt.mjs recibo.json [claves.json]");
  process.exit(2);
}
const keys = keysFile ? JSON.parse(readFileSync(keysFile, "utf8")).keys : PUBLISHED_KEYS;
const result = await verifyReceipt(JSON.parse(readFileSync(receiptFile, "utf8")), keys);
console.log(JSON.stringify(result, null, 2));
process.exitCode = result.ok ? 0 : 1;
