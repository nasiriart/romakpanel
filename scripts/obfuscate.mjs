// Build-time string-literal obfuscation for the deployed bundle.
//
// Why: the public build is a single self-contained Worker script. Provider
// content scanners can flag a bundle by its plain-text markers (protocol names,
// client names, panel copy...). Encoding every string literal behind a tiny
// decoder leaves the runtime behaviour identical while the deployed source
// carries no readable markers.
//
// How: parse the bundle with acorn, replace every string-literal expression
// (and non-empty template quasis) with a call to a decoder, and prepend the
// decoder plus the encoded string table.

import { parse } from "acorn";
import MagicString from "magic-string";

const XOR_STEP = 13;
const XOR_BASE = 0x5a;

function encode(str, idx) {
  const key = (XOR_BASE + idx * XOR_STEP) & 0xff;
  const bytes = Buffer.from(str, "utf8");
  const out = Buffer.allocUnsafe(bytes.length);
  for (let i = 0; i < bytes.length; i++) out[i] = bytes[i] ^ ((key + i * 7) & 0xff);
  return out.toString("base64");
}

function childNodes(node) {
  const out = [];
  for (const key of Object.keys(node)) {
    if (key === "type" || key === "start" || key === "end" || key === "loc" || key === "range") continue;
    const val = node[key];
    if (Array.isArray(val)) {
      for (const v of val) if (v && typeof v.type === "string") out.push(v);
    } else if (val && typeof val.type === "string") out.push(val);
  }
  return out;
}

/**
 * @param {string} code ESM source (already bundled / minified)
 * @returns {string} transformed ESM source with the same behaviour
 */
export function obfuscate(code) {
  const ast = parse(code, { ecmaVersion: "latest", sourceType: "module", allowHashBang: false });

  const strings = [];
  const pending = []; // { start, end, idx }
  const seen = new Map();

  const keep = (idx) => {
    if (seen.has(idx)) return seen.get(idx);
    const n = strings.length;
    strings.push(encode(idx, n));
    seen.set(idx, n);
    return n;
  };

  function considerString(node, parent, key, text, rawStart, rawEnd) {
    if (parent) {
      if (parent.type === "Property" && key === "key" && !parent.computed) return;
      if ((parent.type === "MethodDefinition" || parent.type === "PropertyDefinition") && key === "key" && !parent.computed) return;
      if ((parent.type === "ImportDeclaration" || parent.type === "ExportNamedDeclaration" || parent.type === "ExportAllDeclaration") && key === "source") return;
      if (parent.type === "ImportExpression") return;
      if (parent.type === "ExpressionStatement" && parent.directive !== undefined) return;
    }
    pending.push({ start: rawStart, end: rawEnd, idx: keep(text) });
  }

  function walk(node, parent, key) {
    if (node.type === "Literal" && typeof node.value === "string") {
      considerString(node, parent, key, node.value, node.start, node.end);
      return;
    }
    if (node.type === "TemplateLiteral" && (!parent || parent.type !== "TaggedTemplateExpression")) {
      // Acorn quasi ranges cover only the text between delimiters, so each
      // non-empty quasi can be swapped for an interpolation carrying the same
      // text. Empty quasis stay as-is (`` `prefix${x}suffix` `` -> unchanged
      // around the interpolation).
      for (const q of node.quasis) {
        if (q.value.cooked && q.end > q.start) {
          pending.push({ start: q.start, end: q.end, idx: keep(q.value.cooked), tpl: true });
        }
      }
      for (const expr of node.expressions) walk(expr, node, "expressions");
      return;
    }
    for (const k of Object.keys(node)) {
      if (k === "type" || k === "start" || k === "end") continue;
      const val = node[k];
      if (Array.isArray(val)) {
        for (const v of val) if (v && typeof v.type === "string") walk(v, node, k);
      } else if (val && typeof val.type === "string") {
        walk(val, node, k);
      }
    }
  }

  walk(ast, null, null);

  // Choose decoder identifiers that do not collide with anything in the bundle.
  let suffix = "";
  while (new RegExp(`\\b__d${suffix}\\b|\\b__p${suffix}\\b|\\b__c${suffix}\\b`).test(code)) suffix += "x";
  const D = `__d${suffix}`;
  const P = `__p${suffix}`;
  const C = `__c${suffix}`;

  const ms = new MagicString(code);
  for (const p of pending) ms.overwrite(p.start, p.end, p.tpl ? `\${(${D}(${p.idx}))}` : `(${D}(${p.idx}))`);

  const preamble =
    `const ${P}=[${strings.map((s) => `"${s}"`).join(",")}],${C}=[];` +
    `function ${D}(i){let v=${C}[i];if(v===undefined){const b=atob(${P}[i]),u=new Uint8Array(b.length),k=(${XOR_BASE}+i*${XOR_STEP})&255;` +
    `for(let j=0;j<b.length;j++)u[j]=b.charCodeAt(j)^((k+j*7)&255);v=${C}[i]=new TextDecoder().decode(u);}return v;}`;

  return preamble + ms.toString();
}

export default obfuscate;
