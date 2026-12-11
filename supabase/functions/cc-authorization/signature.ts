// Canvas signatures are PNG data URLs; reject oversized or disguised uploads.
export const MAX_SIGNATURE_BYTES = 1024 * 1024;

export function decodeSignature(value: unknown): Uint8Array {
  const prefix = "data:image/png;base64,";
  if (typeof value !== "string" || !value.startsWith(prefix)) {
    throw new Error("Signature must be a PNG image");
  }
  const encoded = value.slice(prefix.length);
  if (encoded.length > 4 * Math.ceil(MAX_SIGNATURE_BYTES / 3)) {
    throw new Error("Signature image is too large");
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || encoded.length % 4 !== 0) {
    throw new Error("Invalid signature image");
  }
  const bytes = Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0));
  const magic = [137, 80, 78, 71, 13, 10, 26, 10];
  if (bytes.length > MAX_SIGNATURE_BYTES || bytes.length < 45 ||
      !magic.every((byte, index) => bytes[index] === byte)) {
    throw new Error("Invalid signature image");
  }
  const view = new DataView(bytes.buffer);
  if (view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452 ||
      view.getUint32(16) === 0 || view.getUint32(20) === 0 ||
      view.getUint32(16) > 4096 || view.getUint32(20) > 4096) {
    throw new Error("Invalid signature image dimensions");
  }
  let offset = 8;
  let imageData = false;
  while (offset + 12 <= bytes.length) {
    const length = view.getUint32(offset);
    const type = view.getUint32(offset + 4);
    const end = offset + length + 12;
    if (end > bytes.length) break;
    if (type === 0x49444154) imageData = true;
    if (type === 0x49454e44) {
      if (length === 0 && end === bytes.length && imageData) return bytes;
      break;
    }
    offset = end;
  }
  throw new Error("Invalid signature image structure");
}