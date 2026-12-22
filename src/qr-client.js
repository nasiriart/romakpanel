// Bundled into the panel's inline script at build time (see scripts/build.mjs).
// Exposes `__romakQR(text)` which returns an SVG string.
import qrcode from "qrcode-generator";

globalThis.__romakQR = function (text) {
  const qr = qrcode(0, "M");
  qr.addData(String(text));
  qr.make();
  return qr.createSvgTag({ cellSize: 4, margin: 16, scalable: true });
};
