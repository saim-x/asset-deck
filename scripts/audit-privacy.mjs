#!/usr/bin/env node
/**
 * Privacy & Secret Leak Auditor for Asset Deck
 * Scans tracked files and full git history for absolute personal paths,
 * hardcoded drive-letter defaults, scratch paths, or leaked credentials.
 */
import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();

const RULES = [
  { name: "Windows absolute user path", regex: /[A-Z]:\\Users\\[A-Za-z0-9._-]+/gi },
  { name: "Windows escaped user path", regex: /[A-Z]:\\\\Users\\\\[A-Za-z0-9._-]+/gi },
  { name: "macOS personal user path", regex: /\/Users\/(?!<user>|you|username|runner)[A-Za-z0-9._-]{2,}\//g },
  { name: "Scratch directory leak", regex: /\.t3[\\/]+scratch/gi },
  { name: "Hardcoded backup reference constant", regex: /BACKUP_REFS_PATH/g },
  { name: "Hardcoded drive-letter data dir", regex: /["'][DEF]:\\+AssetDeckData/gi },
  { name: "GitHub token", regex: /(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}/g },
  { name: "Private key block", regex: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g }
];

// Exclude this script itself when scanning rule regex text
const SELF_REL = "scripts/audit-privacy.mjs";

function scanText(label, content) {
  const findings = [];
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const rule of RULES) {
      rule.regex.lastIndex = 0;
      const m = rule.regex.exec(line);
      if (m) {
        findings.push({ label, line: i + 1, rule: rule.name, sample: m[0] });
      }
    }
  }
  return findings;
}

function getTrackedFiles() {
  const raw = execSync("git ls-files", { cwd: ROOT, encoding: "utf8" });
  return raw.split(/\r?\n/).filter(Boolean);
}

let allFindings = [];

for (const rel of getTrackedFiles()) {
  if (rel === SELF_REL) continue;
  if (/\.(png|woff2|jpg|jpeg|webp|gif|zxp|ico)$/i.test(rel)) continue;
  const full = path.join(ROOT, rel);
  if (!fs.existsSync(full)) continue;
  const text = fs.readFileSync(full, "utf8");
  allFindings = allFindings.concat(scanText(rel, text));
}

if (process.argv.includes("--history")) {
  const history = execSync('git log -p -- ":(exclude)scripts/audit-privacy.mjs"', {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024
  });
  allFindings = allFindings.concat(scanText("git-history", history));
}

if (allFindings.length > 0) {
  console.error(`Privacy audit FAILED with ${allFindings.length} finding(s):`);
  for (const f of allFindings.slice(0, 40)) {
    console.error(`  - [${f.rule}] ${f.label}:${f.line} -> ${f.sample}`);
  }
  process.exit(1);
}

console.log(
  `Privacy audit PASSED (${getTrackedFiles().length} tracked files${process.argv.includes("--history") ? " + full git history" : ""}: 0 findings).`
);
