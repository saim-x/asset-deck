import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { buildHostCall } from "../../src/client/core/hostBridge";
import { validateEs3Source } from "../../scripts/check-es3.mjs";

test("safely round-trips special characters, quotes, unicode, emojis, and U+2028/U+2029 through evalScript", () => {
  const tricky = {
    path: `F:\\Client's "Final" [Cut]\\効果音 🔥 [100%]\u2028line\u2029sep\\clip.mp4`,
    kind: "video",
    binParts: ["Client's Pack", 'Sub "A" [2026]']
  };

  const script = buildHostCall("insertAsset", tricky);
  let captured = "";
  const sandbox = {
    AD_HOST: {
      insertAsset(jsonStr: string) {
        captured = jsonStr;
        return '{"ok":true}';
      }
    }
  };

  vm.runInNewContext(script, sandbox);
  const decoded = JSON.parse(captured);
  assert.deepEqual(decoded, tricky);
});

test("jsx/host.jsx passes strict ES3 validation and validator rejects ES5+ regressions", () => {
  const hostPath = path.join(process.cwd(), "jsx", "host.jsx");
  const source = fs.readFileSync(hostPath, "utf8");
  const errors = validateEs3Source(source, "jsx/host.jsx");
  assert.deepEqual(errors, []);

  // Negative checks proving validator catches ES5/ES6+ regressions
  assert.ok(validateEs3Source("let x = 1;").length > 0, "Should reject let");
  assert.ok(validateEs3Source("const fn = () => 1;").length > 0, "Should reject arrow/const");
  assert.ok(validateEs3Source("var a = [1, 2]; a.forEach(function(x){});").length > 0, "Should reject forEach");
  assert.ok(validateEs3Source("var k = Object.keys({});").length > 0, "Should reject Object.keys");
  assert.ok(validateEs3Source("var s = ' x '.trim();").length > 0, "Should reject String.trim");
  assert.ok(validateEs3Source("var o = { a: 1, };").length > 0, "Should reject trailing comma");
});
