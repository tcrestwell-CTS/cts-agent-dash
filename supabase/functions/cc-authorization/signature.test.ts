import { strict as assert } from "node:assert";
import { decodeSignature, MAX_SIGNATURE_BYTES } from "./signature.ts";

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";

Deno.test("accepts a real PNG canvas signature", () => {
  assert.equal(decodeSignature(PNG)[0], 137);
});
Deno.test("rejects HTML disguised as a signature", () => {
  assert.throws(() => decodeSignature("data:image/png;base64," + btoa("<script>attack()</script>")));
});
Deno.test("rejects signatures larger than one megabyte", () => {
  assert.equal(MAX_SIGNATURE_BYTES, 1048576);
  assert.throws(() => decodeSignature("data:image/png;base64," + "A".repeat(1398108)));
});
Deno.test("rejects non-PNG and malformed base64 signatures", () => {
  assert.throws(() => decodeSignature(PNG.replace("image/png", "image/svg+xml")));
  assert.throws(() => decodeSignature("data:image/png;base64,!!!!"));
});
Deno.test("rejects trailing active content after a PNG", () => {
  const bytes = decodeSignature(PNG);
  const encoded = btoa(String.fromCharCode(...bytes) + "<script>attack()</script>");
  assert.throws(() => decodeSignature("data:image/png;base64," + encoded));
});
Deno.test("rejects zero or excessive image dimensions", () => {
  for (const width of [0, 4097]) {
    const bytes = decodeSignature(PNG);
    new DataView(bytes.buffer).setUint32(16, width);
    assert.throws(() => decodeSignature("data:image/png;base64," + btoa(String.fromCharCode(...bytes))));
  }
});