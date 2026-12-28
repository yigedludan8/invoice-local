/**
 * Pure-JS local OFD e-invoice reader (ZIP container parser + TextCode XML extractor).
 * Supports STORE (method 0) and DEFLATE (method 8) via browser DecompressionStream
 * or Node.js zlib fallback — zero external dependencies.
 */

const textDecoder = new TextDecoder("utf-8");

function decodeXmlEntities(str) {
  return String(str || "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&amp;/g, "&");
}

async function inflateRaw(compressedBytes) {
  if (typeof DecompressionStream !== "undefined") {
    const ds = new DecompressionStream("deflate-raw");
    const writer = ds.writable.getWriter();
    writer.write(compressedBytes);
    writer.close();
    const out = await new Response(ds.readable).arrayBuffer();
    return new Uint8Array(out);
  }
  const zlib = await import("node:zlib");
  return new Uint8Array(zlib.inflateRawSync(compressedBytes));
}

function findEocdOffset(bytes) {
  const minOffset = Math.max(0, bytes.length - 65557);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = bytes.length - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      return i;
    }
  }
  return -1;
}

/**
 * Extracts entries from a ZIP/OFD byte buffer.
 *
 * @param {Uint8Array} rawBytes
 * @returns {Promise<Array<{ name: string, bytes: Uint8Array }>>}
 */
export async function readZipEntries(rawBytes) {
  const bytes = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocdOffset = findEocdOffset(bytes);
  if (eocdOffset < 0) {
    throw new Error("Invalid OFD/ZIP archive (EOCD not found)");
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  let cdOffset = view.getUint32(eocdOffset + 16, true);
  const entries = [];

  for (let i = 0; i < totalEntries; i++) {
    if (view.getUint32(cdOffset, true) !== 0x02014b50) break;
    const method = view.getUint16(cdOffset + 10, true);
    const compSize = view.getUint32(cdOffset + 20, true);
    const nameLen = view.getUint16(cdOffset + 28, true);
    const extraLen = view.getUint16(cdOffset + 30, true);
    const commentLen = view.getUint16(cdOffset + 32, true);
    const localHeaderOffset = view.getUint32(cdOffset + 42, true);

    const name = textDecoder.decode(bytes.subarray(cdOffset + 46, cdOffset + 46 + nameLen));
    const localNameLen = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const compData = bytes.subarray(dataStart, dataStart + compSize);

    // Only extract XML entries to stay fast and memory-light
    if (/\.xml$/i.test(name)) {
      let decodedBytes = null;
      if (method === 0) {
        decodedBytes = compData;
      } else if (method === 8) {
        decodedBytes = await inflateRaw(compData);
      }
      if (decodedBytes) {
        entries.push({ name, bytes: decodedBytes });
      }
    }

    cdOffset += 46 + nameLen + extraLen + commentLen;
  }

  return entries;
}

/**
 * Extracts readable invoice text from an OFD binary buffer.
 *
 * @param {Uint8Array | ArrayBuffer} ofdBuffer
 * @returns {Promise<{ text: string, xmlSnippets: string[] }>}
 */
export async function extractTextFromOfd(ofdBuffer) {
  const bytes = ofdBuffer instanceof Uint8Array ? ofdBuffer : new Uint8Array(ofdBuffer);
  const entries = await readZipEntries(bytes);
  const chunks = [];
  const xmlSnippets = [];

  for (const entry of entries) {
    const xml = textDecoder.decode(entry.bytes);
    if (/(?:Content|OFD|CustomTags|original_invoice)\.xml$/i.test(entry.name)) {
      xmlSnippets.push(xml);
    }
    const textCodes = xml.matchAll(/<(?:\w+:)?TextCode[^>]*>([\s\S]*?)<\/(?:\w+:)?TextCode>/gi);
    for (const m of textCodes) {
      const clean = decodeXmlEntities(m[1]).trim();
      if (clean) chunks.push(clean);
    }
    // Also grab CustomData/Invoice fields if embedded directly in XML tags
    if (/original_invoice|Attach|Custom/i.test(entry.name)) {
      chunks.push(decodeXmlEntities(xml.replace(/<[^>]+>/g, " ")));
    }
  }

  return {
    text: chunks.join(" ").replace(/\s+/g, " ").trim(),
    xmlSnippets,
  };
}
