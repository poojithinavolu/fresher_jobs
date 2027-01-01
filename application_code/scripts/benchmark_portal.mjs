// Read-only live portal benchmark & invariant verifier
// Usage: node scripts/benchmark_portal.mjs [--out before_portal.json] [--compare before_portal.json]
import fs from "node:fs";
import zlib from "node:zlib";

const BASE = process.env.PORTAL_BASE || "https://quantum-hr-jobs.pages.dev";
const args = process.argv.slice(2);
const outIdx = args.indexOf("--out");
const outPath = outIdx >= 0 ? args[outIdx + 1] : "";
const cmpIdx = args.indexOf("--compare");
const cmpPath = cmpIdx >= 0 ? args[cmpIdx + 1] : "";

async function login(body) {
  const r = await fetch(`${BASE}/api/auth`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const d = await r.json();
  if (!r.ok || !d.ok) throw new Error(`Login failed: ${JSON.stringify(d)}`);
  return d.token || body.passcode;
}

async function timedGet(path, token = "") {
  const headers = {};
  if (token) headers["X-Portal-Passcode"] = token;
  const t0 = performance.now();
  const r = await fetch(`${BASE}${path}`, { headers });
  const buf = Buffer.from(await r.arrayBuffer());
  const ms = Math.round(performance.now() - t0);
  const gz = zlib.gzipSync(buf).length;
  return { status: r.status, ms, bytes: buf.length, gzBytes: gz, body: buf.toString("utf8") };
}

async function measure(label, path, token, runs = 3) {
  const samples = [];
  let last;
  for (let i = 0; i < runs; i++) {
    last = await timedGet(path, token);
    samples.push(last.ms);
  }
  samples.sort((a, b) => a - b);
  return {
    label,
    path,
    status: last.status,
    coldMs: samples[samples.length - 1],
    p50Ms: samples[Math.floor(samples.length / 2)],
    minMs: samples[0],
    bytes: last.bytes,
    gzBytes: last.gzBytes,
    rawBody: last.body,
  };
}

async function main() {
  const stuTok = await login({ expected_role: "student", identifier: "aarav.mehta@qlstudent.in", password: "student@1" });
  const facTok = await login({ expected_role: "faculty", identifier: "tammalisuresh.official@gmail.com", password: "Suresh@QL2026" });
  const hrTok = "QuantumHR@2026";
  const admTok = await login({ expected_role: "admin", passcode: "QuantumAdmin@2026" });

  const targets = [
    ["GET / (index.html)", "/", ""],
    ["GET /styles.css", "/styles.css?v=28", ""],
    ["GET /api/student-config", "/api/student-config", ""],
    ["GET /api/jobs?scope=student", "/api/jobs?scope=student", stuTok],
    ["GET /api/student/assessments", "/api/student/assessments", stuTok],
    ["GET /api/student/applications", "/api/student/applications", stuTok],
    ["GET /api/geofence/status (stu)", "/api/geofence/status", stuTok],
    ["GET /api/hot-topics", "/api/hot-topics", stuTok],
    ["GET /api/hot-topics/detail", "/api/hot-topics/detail?skill=Python", stuTok],
    ["GET /api/faculty/dashboard", "/api/faculty/dashboard", facTok],
    ["GET /api/faculty/curriculum", "/api/faculty/curriculum", facTok],
    ["GET /api/faculty/topics", "/api/faculty/topics", facTok],
    ["GET /api/faculty/attendance", "/api/faculty/attendance?batch=NASSCOM%20FSWD%20Batch%20Commerce-Analytics%20Batch-1", facTok],
    ["GET /api/faculty/results", "/api/faculty/results", facTok],
    ["GET /api/faculty/feedback", "/api/faculty/feedback", facTok],
    ["GET /api/jobs (HR all)", "/api/jobs", hrTok],
    ["GET /api/status (HR runs)", "/api/status", hrTok],
    ["GET /api/admin/overview", "/api/admin/overview", admTok],
    ["GET /api/admin/batches", "/api/admin/batches", admTok],
    ["GET /api/admin/students", "/api/admin/students", admTok],
    ["GET /api/admin/faculty", "/api/admin/faculty", admTok],
    ["GET /api/admin/topics", "/api/admin/topics", admTok],
    ["GET /api/admin/usage", "/api/admin/usage", admTok],
    ["GET /api/admin/usage-inactive", "/api/admin/usage-inactive", admTok],
    ["GET /api/admin/feedback-analytics", "/api/admin/feedback-analytics", admTok],
  ];

  const results = [];
  const bodies = {};
  for (const [label, path, tok] of targets) {
    const m = await measure(label, path, tok, 3);
    bodies[label] = m.rawBody;
    delete m.rawBody;
    results.push(m);
  }

  // Invariant checks
  const ov = JSON.parse(bodies["GET /api/admin/overview"] || "{}").stats || {};
  const hrJobs = JSON.parse(bodies["GET /api/jobs (HR all)"] || "{}").jobs || [];
  const invariants = {
    batches_gte_24: ov.batches >= 24,
    subtopics_gte_231: ov.topics >= 231,
    assessments_gte_131: ov.assessments >= 131,
    faculty_gte_7: ov.faculty >= 7,
    students_gte_13: ov.students >= 13,
    hr_jobs_gte_473: hrJobs.length >= 473,
    raw_stats: { ...ov, hr_jobs: hrJobs.length },
  };

  // RBAC security guards
  const g1 = (await timedGet("/api/admin/overview", "")).status === 401;
  const g2 = (await timedGet("/api/admin/overview", stuTok)).status === 401;
  const g3 = (await timedGet("/api/admin/overview", facTok)).status === 401;
  const g4 = (await timedGet("/api/faculty/dashboard", stuTok)).status === 401;
  const g5 = (await timedGet("/api/faculty/custom-assessments", "")).status === 401;
  const g6 = (await timedGet("/api/faculty/custom-assessments", stuTok)).status === 401;
  const g7 = (await timedGet("/api/student/custom-assessments", "")).status === 401;
  const g8 = (await timedGet("/api/class-notes/detail?id=NONEXISTENT", "")).status === 401;
  const rbac = {
    unauth_admin_401: g1,
    stu_admin_401: g2,
    fac_admin_401: g3,
    stu_fac_401: g4,
    unauth_fac_casm_401: g5,
    stu_fac_casm_401: g6,
    unauth_stu_casm_401: g7,
    unauth_notes_401: g8,
  };

  const snapshot = { timestamp: new Date().toISOString(), base: BASE, results, invariants, rbac };

  console.log("=== PORTAL BENCHMARK ===");
  for (const r of results) {
    console.log(`${r.label.padEnd(32)} ${String(r.status).padEnd(4)} p50=${String(r.p50Ms).padStart(4)}ms  min=${String(r.minMs).padStart(4)}ms  max=${String(r.coldMs).padStart(4)}ms  raw=${String(r.bytes).padStart(7)}B  gz=${String(r.gzBytes).padStart(6)}B`);
  }
  console.log("INVARIANTS:", JSON.stringify(invariants));
  console.log("RBAC:", JSON.stringify(rbac));

  if (outPath) fs.writeFileSync(outPath, JSON.stringify(snapshot, null, 2));

  if (cmpPath && fs.existsSync(cmpPath)) {
    const before = JSON.parse(fs.readFileSync(cmpPath, "utf8"));
    console.log("\n=== BEFORE vs AFTER (p50 ms) ===");
    const bMap = new Map(before.results.map((x) => [x.label, x]));
    for (const a of results) {
      const b = bMap.get(a.label);
      if (!b) continue;
      const pct = b.p50Ms ? Math.round(((a.p50Ms - b.p50Ms) / b.p50Ms) * 100) : 0;
      console.log(`${a.label.padEnd(32)} ${String(b.p50Ms).padStart(5)}ms -> ${String(a.p50Ms).padStart(5)}ms (${pct > 0 ? "+" : ""}${pct}%)  | ${b.bytes}B -> ${a.bytes}B`);
    }
  }

  const allOk = Object.values(invariants).every((v) => typeof v !== "boolean" || v) && Object.values(rbac).every(Boolean);
  if (!allOk) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
