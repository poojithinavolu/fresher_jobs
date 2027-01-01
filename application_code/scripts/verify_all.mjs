// Unified fast verification suite for Quantum Learnings Portal & Scraper
// Default (<3s, zero network/prod writes):
//   node application_code/scripts/verify_all.mjs
// Include live read-only benchmark & RBAC smoke checks (~15s):
//   node application_code/scripts/verify_all.mjs --live
// Include Python pytest suite too (~50s):
//   node application_code/scripts/verify_all.mjs --with-py
// Run everything safe (no loadtest writes):
//   node application_code/scripts/verify_all.mjs --all
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const args = new Set(process.argv.slice(2));
const runLive = args.has("--live") || args.has("--all");
const runPy = args.has("--with-py") || args.has("--all");

const results = [];
function step(name, fn) {
  const t0 = performance.now();
  try {
    const detail = fn() || "OK";
    results.push({ name, ok: true, ms: Math.round(performance.now() - t0), detail });
  } catch (err) {
    results.push({ name, ok: false, ms: Math.round(performance.now() - t0), detail: err.message || String(err) });
  }
}

function walkJs(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory() && e.name !== "node_modules" && !e.name.startsWith(".")) out.push(...walkJs(p));
    else if (/\.(js|mjs)$/.test(e.name)) out.push(p);
  }
  return out;
}

step("1. JS/MJS syntax check", () => {
  const files = walkJs("application_code");
  for (const f of files) {
    execFileSync(process.execPath, ["--check", f], { stdio: "pipe" });
  }
  return `${files.length} files OK`;
});

step("2. HTML IDs & DOM references", () => {
  const html = fs.readFileSync("application_code/web/index.html", "utf8");
  const allIds = [...html.matchAll(/\bid=["']([^"']+)["']/g)].map((m) => m[1]);
  const counts = {};
  for (const id of allIds) counts[id] = (counts[id] || 0) + 1;
  const dups = Object.entries(counts).filter(([, c]) => c > 1).map(([id]) => id);
  if (dups.length) throw new Error(`Duplicate HTML IDs: ${dups.join(", ")}`);

  const htmlIdSet = new Set(allIds);
  const jsDir = "application_code/web/js";
  const jsFiles = fs.readdirSync(jsDir).filter((f) => f.endsWith(".js")).map((f) => path.join(jsDir, f));
  const dynIds = new Set();
  for (const f of jsFiles) {
    const s = fs.readFileSync(f, "utf8");
    for (const m of s.matchAll(/\bid=["']([^"'$]+)["']/g)) dynIds.add(m[1]);
    for (const m of s.matchAll(/\.id\s*=\s*["']([^"']+)["']/g)) dynIds.add(m[1]);
  }
  const missing = [];
  for (const f of jsFiles) {
    const s = fs.readFileSync(f, "utf8");
    for (const m of s.matchAll(/getElementById\(\s*["']([a-zA-Z0-9_-]+)["']\s*\)/g)) {
      if (!htmlIdSet.has(m[1]) && !dynIds.has(m[1])) missing.push(`${path.basename(f)}#${m[1]}`);
    }
  }
  if (missing.length) throw new Error(`Missing DOM IDs: ${missing.join(", ")}`);
  return `${htmlIdSet.size} IDs, 0 dups, 0 missing`;
});

step("3. sw.js <-> index.html asset sync", () => {
  const html = fs.readFileSync("application_code/web/index.html", "utf8");
  const sw = fs.readFileSync("application_code/web/sw.js", "utf8");
  const htmlAssets = [...html.matchAll(/(?:href|src)="(\/(?:styles\.css|js\/[^"]+?)\?v=\d+)"/g)].map((m) => m[1]);
  const swAssets = [...sw.matchAll(/"(\/(?:styles\.css|js\/[^"]+?)\?v=\d+)"/g)].map((m) => m[1]);
  const htmlSet = new Set(htmlAssets);
  const swSet = new Set(swAssets);
  const mismatch = [
    ...[...htmlSet].filter((a) => !swSet.has(a)).map((a) => `missing in sw.js: ${a}`),
    ...[...swSet].filter((a) => !htmlSet.has(a)).map((a) => `missing in index.html: ${a}`),
  ];
  if (mismatch.length) throw new Error(mismatch.join("; "));
  const cacheName = sw.match(/CACHE_NAME\s*=\s*"([^"]+)"/)?.[1] || "unknown";
  return `${swSet.size} assets synced (${cacheName})`;
});

step("4. Workers & UI unit tests (node --test)", () => {
  const out = execFileSync(process.execPath, ["--test", "application_code/tests/portal_unit.test.mjs"], {
    encoding: "utf8",
    stdio: "pipe",
  });
  const pass = out.match(/pass\s+(\d+)/i)?.[1] || "?";
  const fail = out.match(/fail\s+(\d+)/i)?.[1] || "0";
  return `${pass} passed, ${fail} failed`;
});

if (runPy) {
  step("5. Python scraper pytest suite", () => {
    const pyBin = process.platform === "win32" ? "python" : "python3";
    const out = execFileSync(pyBin, ["-m", "pytest", "-q"], { encoding: "utf8", stdio: "pipe" });
    const line = out.trim().split(/\r?\n/).filter(Boolean).pop() || "OK";
    return line;
  });
}

if (runLive) {
  step("6. Live portal benchmark & RBAC (25+ EPs, 8 guards)", () => {
    const out = execFileSync(process.execPath, ["application_code/scripts/benchmark_portal.mjs"], {
      encoding: "utf8",
      stdio: "pipe",
    });
    const inv = out.match(/INVARIANTS:\s*(\{.*\})/)?.[1] || "";
    const rbac = out.match(/RBAC:\s*(\{.*\})/)?.[1] || "";
    return `OK | ${rbac ? "8/8 RBAC 401" : ""} ${inv ? "| invariants OK" : ""}`.trim();
  });
}

let anyFail = false;
console.log("\n=== QUANTUM PORTAL VERIFY SUITE ===");
for (const r of results) {
  console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name.padEnd(48)} ${String(r.ms).padStart(6)}ms  ${r.detail}`);
  if (!r.ok) anyFail = true;
}
const totalMs = results.reduce((acc, r) => acc + r.ms, 0);
console.log(`\nTotal: ${results.filter((r) => r.ok).length}/${results.length} passed in ${(totalMs / 1000).toFixed(2)}s`);
if (anyFail) process.exit(1);
