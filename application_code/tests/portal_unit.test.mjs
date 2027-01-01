import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

import {
  cleanTranscriptText,
  estimateClassNotesMaxTokens,
  buildClassNotesPdfBase64,
} from "../web/functions/api/lib/class_notes.js";
import { signRoleToken, verifyRoleToken, resolveAuth } from "../web/functions/api/lib/auth.js";
import {
  makeJobKey,
  computeJobMatch,
  haversineMeters,
  istDateDiffDays,
  normalizePhone,
} from "../web/functions/api/lib/config.js";

test("class_notes: cleanTranscriptText strips WEBVTT/SRT timestamps", () => {
  const raw = `WEBVTT\n\n1\n00:00:01.000 --> 00:00:04.500\nHello everyone today we learn SQL.\n\n2\n00:00:05.000 --> 00:00:08.000\n[00:05] Joins connect tables.`;
  const cleaned = cleanTranscriptText(raw);
  assert.ok(!cleaned.includes("WEBVTT"));
  assert.ok(!cleaned.includes("-->"));
  assert.ok(!cleaned.includes("[00:05]"));
  assert.match(cleaned, /SQL/);
  assert.match(cleaned, /Joins connect tables/);
});

test("class_notes: estimateClassNotesMaxTokens stays bounded and scales", () => {
  assert.equal(estimateClassNotesMaxTokens(50), 950);
  const mid = estimateClassNotesMaxTokens(1500);
  assert.ok(mid > 1200 && mid < 2500);
  assert.equal(estimateClassNotesMaxTokens(50000), 4000);
});

test("class_notes: buildClassNotesPdfBase64 produces valid multi-page PDF 1.4 with crisp footer", () => {
  const longMd = [
    "# Python's Lists & Dicts",
    "> **Quick Summary:** Core mutable structures for fresher interviews.",
    "## 1. Key Concepts",
    ...Array.from({ length: 70 }, (_, i) => `- **Point ${i + 1}:** Explanation with → arrow and — dash.`),
    "```sql",
    "SELECT s.name FROM Students s LEFT JOIN Batches b ON s.batch_id = b.batch_id;",
    "```",
  ].join("\n");
  const r = buildClassNotesPdfBase64(
    { topic_title: "Python's Lists & Dicts", batch_name: "Batch-1", faculty_name: "Trainer", att_date: "2027-01-01" },
    longMd
  );
  const pdf = Buffer.from(r.base64, "base64").toString("ascii");
  assert.ok(r.pageCount >= 2, `Expected multi-page PDF, got ${r.pageCount}`);
  assert.ok(pdf.startsWith("%PDF-1.4"));
  assert.ok(pdf.endsWith("%%EOF"));
  assert.ok(pdf.includes("Quantum Learnings | Class Notes \\(2027-01-01\\)"));
  assert.ok(pdf.includes(`Page ${r.pageCount} of ${r.pageCount}`));
});

test("auth: signRoleToken and verifyRoleToken round-trip and reject tampering/wrong prefix", async () => {
  const env = { HR_PASSCODE: "unit-test-secret" };
  const tok = await signRoleToken("stu", "alice@example.com", env);
  assert.equal(await verifyRoleToken("stu", tok, env), "alice@example.com");
  assert.equal(await verifyRoleToken("fac", tok, env), null);
  assert.equal(await verifyRoleToken("stu", tok + "x", env), null);

  const authRes = await resolveAuth(new Request("https://example.com/api/test"), env);
  assert.deepEqual(authRes, { role: null, email: null });

  const stuAuth = await resolveAuth(
    new Request("https://example.com/api/test", { headers: { "X-Portal-Passcode": tok } }),
    env
  );
  assert.deepEqual(stuAuth, { role: "student", email: "alice@example.com" });
});

test("config: makeJobKey, computeJobMatch, haversineMeters, istDateDiffDays, normalizePhone", () => {
  const k1 = makeJobKey("https://example.com/job/1?utm=abc", "Software Engineer", "Acme");
  const k2 = makeJobKey("https://example.com/job/1?utm=abc", "Software Engineer", "Acme");
  assert.equal(k1, k2);
  assert.ok(k1.length > 0);

  const match = computeJobMatch(
    { skills: "Python, SQL, HTML/CSS, React", stream: "CSE", location: "Hyderabad" },
    { title: "Full Stack Developer", required_skills: "Python, SQL, React, Docker" }
  );
  assert.ok(match && typeof match.match_score === "number");
  assert.ok(match.match_score >= 50 && match.match_score <= 100);

  const dZero = haversineMeters(17.385, 78.4867, 17.385, 78.4867);
  assert.ok(dZero < 0.1);
  const dHyd = haversineMeters(17.385, 78.4867, 17.394, 78.4867);
  assert.ok(dHyd > 950 && dHyd < 1050);

  assert.equal(istDateDiffDays("2027-01-01", "2027-01-01"), 0);
  assert.equal(istDateDiffDays("2026-12-25", "2027-01-01"), 7);

  assert.equal(normalizePhone("+91 98765-43210"), "9876543210");
  assert.equal(normalizePhone("09876543210"), "9876543210");
});

test("frontend core.js: esc() escapes single quotes to prevent broken onclick attributes", () => {
  const corePath = path.resolve("application_code/web/js/core.js");
  const src = fs.readFileSync(corePath, "utf8");
  const m = src.match(/function esc\(s\)\s*\{[\s\S]*?\n\}/);
  assert.ok(m, "esc() function not found in core.js");
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(m[0], ctx);
  assert.equal(
    ctx.esc(`<a href="x" onclick='y'>&</a>`),
    `&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;&lt;/a&gt;`
  );
});
