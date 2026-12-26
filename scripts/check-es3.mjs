#!/usr/bin/env node
/**
 * Strict ES3 Validator for Adobe Premiere Pro ExtendScript (jsx/host.jsx).
 * 1) Parses with acorn at ecmaVersion: 3 (allowReserved: false) to forbid all ES5+ syntax.
 * 2) Audits AST CallExpressions / MemberExpressions / Identifiers for ES5+ runtime APIs
 *    that do not exist in ExtendScript's ES3 engine.
 */
import fs from "node:fs";
import path from "node:path";
import * as acorn from "acorn";

const TARGET = process.argv[2] || path.join(process.cwd(), "jsx", "host.jsx");

const BANNED_METHODS = new Set([
  "forEach",
  "map",
  "filter",
  "reduce",
  "reduceRight",
  "some",
  "every",
  "find",
  "findIndex",
  "includes",
  "startsWith",
  "endsWith",
  "trim",
  "trimStart",
  "trimEnd",
  "padStart",
  "padEnd",
  "flat",
  "flatMap",
  "repeat",
  "replaceAll",
  "bind"
]);

const BANNED_STATIC = [
  ["Object", "keys"],
  ["Object", "values"],
  ["Object", "entries"],
  ["Object", "assign"],
  ["Object", "create"],
  ["Object", "defineProperty"],
  ["Object", "freeze"],
  ["Object", "fromEntries"],
  ["Array", "isArray"],
  ["Array", "from"],
  ["Array", "of"],
  ["Date", "now"],
  ["Number", "isFinite"],
  ["Number", "isNaN"],
  ["Number", "isInteger"]
];

const BANNED_GLOBALS = new Set([
  "Promise",
  "Symbol",
  "Map",
  "Set",
  "WeakMap",
  "WeakSet",
  "Proxy",
  "Reflect",
  "BigInt",
  "globalThis"
]);

function walk(node, visitor) {
  if (!node || typeof node !== "object") return;
  visitor(node);
  for (const key of Object.keys(node)) {
    if (key === "start" || key === "end" || key === "loc") continue;
    const child = node[key];
    if (Array.isArray(child)) {
      for (const item of child) walk(item, visitor);
    } else if (child && typeof child.type === "string") {
      walk(child, visitor);
    }
  }
}

export function validateEs3Source(source, filename = "host.jsx") {
  const errors = [];
  let ast;
  try {
    ast = acorn.parse(source, {
      ecmaVersion: 3,
      sourceType: "script",
      allowReserved: false,
      locations: true
    });
  } catch (err) {
    const loc = err.loc ? `:${err.loc.line}:${err.loc.column}` : "";
    errors.push(`ES3 syntax error in ${filename}${loc}: ${err.message}`);
    return errors;
  }

  walk(ast, (node) => {
    if (node.type === "CallExpression" && node.callee && node.callee.type === "MemberExpression" && !node.callee.computed) {
      const propName = node.callee.property && node.callee.property.name;
      const objName = node.callee.object && node.callee.object.type === "Identifier" ? node.callee.object.name : "";

      if (propName && BANNED_METHODS.has(propName)) {
        errors.push(`ES5+ method '.${propName}()' at ${filename}:${node.loc.start.line}:${node.loc.start.column}`);
      }
      for (const [cls, method] of BANNED_STATIC) {
        if (objName === cls && propName === method) {
          errors.push(`ES5+ static API '${cls}.${method}()' at ${filename}:${node.loc.start.line}:${node.loc.start.column}`);
        }
      }
    }
    if (node.type === "NewExpression" && node.callee && node.callee.type === "Identifier") {
      if (BANNED_GLOBALS.has(node.callee.name)) {
        errors.push(`ES6+ constructor 'new ${node.callee.name}()' at ${filename}:${node.loc.start.line}:${node.loc.start.column}`);
      }
    }
    if (node.type === "Identifier" && BANNED_GLOBALS.has(node.name)) {
      // Allow property names inside non-computed member expressions (handled separately)
      errors.push(`ES6+ global '${node.name}' at ${filename}:${node.loc.start.line}:${node.loc.start.column}`);
    }
  });

  return errors;
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, "/")}` || process.argv[1]?.endsWith("check-es3.mjs")) {
  if (!fs.existsSync(TARGET)) {
    console.error(`Target ExtendScript file not found: ${TARGET}`);
    process.exit(1);
  }
  const source = fs.readFileSync(TARGET, "utf8");
  const errors = validateEs3Source(source, path.relative(process.cwd(), TARGET));
  if (errors.length > 0) {
    console.error("ExtendScript ES3 check FAILED:");
    for (const err of errors) console.error("  - " + err);
    process.exit(1);
  }
  console.log(`ExtendScript ES3 check PASSED (${path.relative(process.cwd(), TARGET)}, ${source.length} bytes).`);
}
