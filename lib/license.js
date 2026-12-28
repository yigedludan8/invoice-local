/**
 * Offline Ed25519 asymmetric CDKey verifier for 票小助 InvoiceLocal.
 * Key format: INV1-<base64url(JSON payload)>.<base64url(64-byte Ed25519 signature)>
 * Runs 100% locally via WebCrypto SubtleCrypto — zero server calls.
 */

export const FREE_INVOICE_LIMIT = 5;

// Replaced automatically by tools/keygen.mjs with the seller's real 32-byte Ed25519 public key.
export const SELLER_ED25519_PUBLIC_KEY_HEX = "0cdd59031f076984ff5c95b747e7552d7d9d84da535ef2a79b1586d18b58113a";

// Optional checkout link (auto-hidden when empty)
export const BUY_URL = "";

const STORAGE_KEY = "invoicelocal_license_v1";
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();
const memoryStore = new Map();

function hexToBytes(hex) {
  const clean = String(hex || "").trim();
  if (!/^[0-9a-f]{64}$/i.test(clean)) throw new Error("Invalid Ed25519 public key hex");
  const bytes = new Uint8Array(32);
  for (let i = 0; i < 32; i++) {
    bytes[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function base64UrlToBytes(input) {
  const b64 = String(input).replace(/-/g, "+").replace(/_/g, "/");
  const pad = "=".repeat((4 - (b64.length % 4)) % 4);
  const bin = atob(b64 + pad);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

export async function verifyOfflineInvoiceKey(
  cdKey,
  publicKeyHex = SELLER_ED25519_PUBLIC_KEY_HEX,
  nowSec = Math.floor(Date.now() / 1000)
) {
  const trimmed = String(cdKey || "").trim();
  if (!trimmed.startsWith("INV1-")) return { valid: false, reason: "INVALID_PREFIX" };

  const parts = trimmed.slice(5).split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { valid: false, reason: "MALFORMED_KEY" };

  const [payloadB64u, sigB64u] = parts;
  let pubBytes, sigBytes, payloadBytes;
  try {
    pubBytes = hexToBytes(publicKeyHex);
    sigBytes = base64UrlToBytes(sigB64u);
    payloadBytes = base64UrlToBytes(payloadB64u);
  } catch {
    return { valid: false, reason: "INVALID_ENCODING" };
  }

  if (sigBytes.length !== 64) return { valid: false, reason: "INVALID_SIGNATURE_LENGTH" };

  let ok = false;
  try {
    const key = await globalThis.crypto.subtle.importKey("raw", pubBytes, { name: "Ed25519" }, false, ["verify"]);
    ok = await globalThis.crypto.subtle.verify({ name: "Ed25519" }, key, sigBytes, textEncoder.encode(payloadB64u));
  } catch (err) {
    return { valid: false, reason: `CRYPTO_ERROR: ${err?.message || err}` };
  }

  if (!ok) return { valid: false, reason: "SIGNATURE_MISMATCH" };

  let payload;
  try {
    payload = JSON.parse(textDecoder.decode(payloadBytes));
  } catch {
    return { valid: false, reason: "INVALID_PAYLOAD_JSON" };
  }

  if (!payload || payload.v !== 1 || payload.sku !== "INVPRO") {
    return { valid: false, reason: "INVALID_SKU" };
  }

  const exp = Number(payload.exp || 0);
  if (exp !== 0 && exp <= nowSec) {
    return { valid: false, reason: "EXPIRED", license: payload };
  }

  return {
    valid: true,
    license: {
      key: trimmed,
      id: payload.id || "",
      plan: payload.plan || "LIFETIME",
      exp,
      activatedAt: nowSec,
    },
  };
}

export async function getStoredInvoiceLicense() {
  let raw = null;
  if (typeof globalThis.localStorage?.getItem === "function") {
    const s = globalThis.localStorage.getItem(STORAGE_KEY);
    raw = s ? JSON.parse(s) : null;
  } else {
    raw = memoryStore.get(STORAGE_KEY) || null;
  }
  if (!raw?.key) return { isPro: false, license: null };
  const check = await verifyOfflineInvoiceKey(raw.key);
  if (!check.valid) {
    clearInvoiceLicense();
    return { isPro: false, license: null };
  }
  return { isPro: true, license: check.license };
}

export function saveInvoiceLicense(license) {
  if (typeof globalThis.localStorage?.setItem === "function") {
    globalThis.localStorage.setItem(STORAGE_KEY, JSON.stringify(license));
  } else {
    memoryStore.set(STORAGE_KEY, license);
  }
}

export function clearInvoiceLicense() {
  if (typeof globalThis.localStorage?.removeItem === "function") {
    globalThis.localStorage.removeItem(STORAGE_KEY);
  } else {
    memoryStore.delete(STORAGE_KEY);
  }
}
