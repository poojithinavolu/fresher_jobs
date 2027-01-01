import { istNowStr, makeId, jsonResponse } from "../../lib/config.js";
import { resolveAuth } from "../../lib/auth.js";
import { isD1Enabled, ensureGeoTables } from "../../lib/db.js";

export async function handleFacultyCustomAssessments(context, url, path) {
  const { request, env } = context;

  // LIST CUSTOM ASSESSMENTS (Faculty / Admin)
  if (path === "/api/faculty/custom-assessments" && request.method === "GET") {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "faculty" && auth.role !== "admin") {
      return jsonResponse({ ok: false, error: "Faculty access required" }, 401);
    }
    if (!isD1Enabled(env)) return jsonResponse({ ok: false, error: "Cloudflare D1 is required." }, 503);
    try {
      await ensureGeoTables(env);
      const isGeneric = !auth.email || auth.email === "faculty@quantumlearnings.in" || auth.role === "admin";
      const facEmail = String(auth.email || "").trim().toLowerCase();
      const batchFilter = String(url.searchParams.get("batch") || "").trim().toLowerCase();

      const [asmRes, subRes, stuCountsRes, batRes] = await Promise.all([
        env.DB.prepare("SELECT * FROM custom_assessments ORDER BY created_at DESC LIMIT 200").all(),
        env.DB.prepare("SELECT assessment_id, status FROM custom_assessment_submissions").all().catch(() => ({ results: [] })),
        env.DB.prepare("SELECT LOWER(TRIM(batch)) AS batch_key, COUNT(*) AS cnt FROM students WHERE email IS NOT NULL AND TRIM(email) != '' AND batch IS NOT NULL AND TRIM(batch) != '' GROUP BY LOWER(TRIM(batch))").all().catch(() => ({ results: [] })),
        isGeneric
          ? Promise.resolve({ results: [] })
          : env.DB.prepare("SELECT name FROM batches WHERE LOWER(faculty_email) = ?").bind(facEmail).all().catch(() => ({ results: [] })),
      ]);

      const assignedSet = new Set((batRes.results || []).map((r) => String(r.name || "").trim().toLowerCase()).filter(Boolean));
      const stuCountByBatch = {};
      for (const r of stuCountsRes.results || []) {
        if (r.batch_key) stuCountByBatch[r.batch_key] = Number(r.cnt || 0);
      }
      const subCounts = {};
      for (const s of subRes.results || []) {
        const aid = String(s.assessment_id || "");
        if (!subCounts[aid]) subCounts[aid] = { submitted: 0, reviewed: 0 };
        subCounts[aid].submitted++;
        if (String(s.status || "").toLowerCase() === "reviewed") subCounts[aid].reviewed++;
      }

      const items = (asmRes.results || [])
        .filter((a) => {
          const bKey = String(a.batch_name || "").trim().toLowerCase();
          const ownerKey = String(a.faculty_email || "").trim().toLowerCase();
          if (!isGeneric && ownerKey !== facEmail && !assignedSet.has(bKey)) return false;
          if (batchFilter && bKey !== batchFilter) return false;
          return true;
        })
        .map((a) => {
          const bKey = String(a.batch_name || "").trim().toLowerCase();
          const sc = subCounts[a.id] || { submitted: 0, reviewed: 0 };
          return {
            ...a,
            submitted_count: sc.submitted,
            reviewed_count: sc.reviewed,
            expected_students: stuCountByBatch[bKey] || 0,
          };
        });

      return jsonResponse({ ok: true, assessments: items });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }

  // CREATE CUSTOM ASSESSMENT (Faculty / Admin)
  if (path === "/api/faculty/custom-assessments" && request.method === "POST") {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "faculty" && auth.role !== "admin") {
      return jsonResponse({ ok: false, error: "Faculty access required" }, 401);
    }
    if (!isD1Enabled(env)) return jsonResponse({ ok: false, error: "Cloudflare D1 is required." }, 503);
    try {
      await ensureGeoTables(env);
      const body = await request.json();
      const title = String(body.title || "").trim();
      const description = String(body.description || "").trim();
      const batchName = String(body.batch_name || "").trim();
      const courseName = String(body.course_name || "").trim();
      let donor = String(body.donor || "").trim();
      const dueDate = /^\d{4}-\d{2}-\d{2}$/.test(String(body.due_date || "").trim())
        ? String(body.due_date).trim()
        : "";
      const maxScoreRaw = Number(body.max_score);
      const maxScore = Number.isFinite(maxScoreRaw) && maxScoreRaw > 0 && maxScoreRaw <= 1000 ? Math.round(maxScoreRaw) : 100;

      if (!title) return jsonResponse({ ok: false, error: "Assessment Name is required." }, 400);
      if (!description || description.length < 10) {
        return jsonResponse({ ok: false, error: "Please add clear instructions / description (at least 10 characters)." }, 400);
      }
      if (!batchName) return jsonResponse({ ok: false, error: "Please select a batch to assign this assessment to." }, 400);

      if (!donor) {
        const bRow = await env.DB.prepare("SELECT donor FROM batches WHERE LOWER(TRIM(name)) = ? LIMIT 1").bind(batchName.toLowerCase()).first().catch(() => null);
        donor = bRow?.donor || "";
      }

      const facEmail = String(auth.email || "").trim().toLowerCase();
      let facName = String(body.faculty_name || "").trim();
      if (!facName && facEmail) {
        const fRow = await env.DB.prepare("SELECT name FROM faculty WHERE LOWER(TRIM(email)) = ? LIMIT 1").bind(facEmail).first().catch(() => null);
        facName = fRow?.name || facEmail.split("@")[0];
      }
      if (!facName) facName = "Faculty";

      const id = makeId("CASM");
      const now = istNowStr();
      await env.DB.prepare(
        `INSERT INTO custom_assessments
         (id, title, description, course_name, batch_name, donor, due_date, max_score, faculty_email, faculty_name, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(id, title, description, courseName, batchName, donor, dueDate, maxScore, facEmail, facName, now, now).run();

      return jsonResponse({
        ok: true,
        id,
        message: `Custom assessment "${title}" assigned to ${batchName}! Students can now upload their files.`,
      });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }

  // DELETE CUSTOM ASSESSMENT (Faculty owner / Admin)
  if (path === "/api/faculty/custom-assessments" && request.method === "DELETE") {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "faculty" && auth.role !== "admin") {
      return jsonResponse({ ok: false, error: "Faculty access required" }, 401);
    }
    if (!isD1Enabled(env)) return jsonResponse({ ok: false, error: "Cloudflare D1 is required." }, 503);
    try {
      await ensureGeoTables(env);
      const id = String(url.searchParams.get("id") || "").trim();
      if (!id) return jsonResponse({ ok: false, error: "Missing assessment id." }, 400);
      const existing = await env.DB.prepare("SELECT id, faculty_email FROM custom_assessments WHERE id = ? LIMIT 1").bind(id).first();
      if (!existing) return jsonResponse({ ok: false, error: "Custom assessment not found." }, 404);
      const isGeneric = !auth.email || auth.email === "faculty@quantumlearnings.in" || auth.role === "admin";
      if (!isGeneric && String(existing.faculty_email || "").trim().toLowerCase() !== String(auth.email || "").trim().toLowerCase()) {
        return jsonResponse({ ok: false, error: "You can only delete assessments you created." }, 403);
      }
      await env.DB.batch([
        env.DB.prepare("DELETE FROM custom_assessment_submissions WHERE assessment_id = ?").bind(id),
        env.DB.prepare("DELETE FROM custom_assessments WHERE id = ?").bind(id),
      ]);
      return jsonResponse({ ok: true, message: "Custom assessment deleted." });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }

  // LIST SUBMISSIONS + PENDING STUDENTS FOR AN ASSESSMENT (Faculty / Admin)
  if (path === "/api/faculty/custom-assessments/submissions" && request.method === "GET") {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "faculty" && auth.role !== "admin") {
      return jsonResponse({ ok: false, error: "Faculty access required" }, 401);
    }
    if (!isD1Enabled(env)) return jsonResponse({ ok: false, error: "Cloudflare D1 is required." }, 503);
    try {
      await ensureGeoTables(env);
      const assessmentId = String(url.searchParams.get("assessment_id") || "").trim();
      if (!assessmentId) return jsonResponse({ ok: false, error: "Missing assessment_id." }, 400);

      const asm = await env.DB.prepare("SELECT * FROM custom_assessments WHERE id = ? LIMIT 1").bind(assessmentId).first();
      if (!asm) return jsonResponse({ ok: false, error: "Custom assessment not found." }, 404);
      const isGeneric = !auth.email || auth.email === "faculty@quantumlearnings.in" || auth.role === "admin";
      if (!isGeneric && String(asm.faculty_email || "").trim().toLowerCase() !== String(auth.email || "").trim().toLowerCase()) {
        return jsonResponse({ ok: false, error: "You can only view submissions for assessments you created." }, 403);
      }

      const [subRes, stuRes] = await Promise.all([
        env.DB.prepare("SELECT * FROM custom_assessment_submissions WHERE assessment_id = ? ORDER BY submitted_at DESC").bind(assessmentId).all(),
        env.DB.prepare("SELECT name, email, batch FROM students WHERE LOWER(TRIM(batch)) = ? ORDER BY name ASC").bind(String(asm.batch_name || "").trim().toLowerCase()).all().catch(() => ({ results: [] })),
      ]);

      const subs = subRes.results || [];
      const submittedEmails = new Set(subs.map((s) => String(s.student_email || "").trim().toLowerCase()));
      const pendingStudents = (stuRes.results || [])
        .filter((st) => st.email && !submittedEmails.has(String(st.email).trim().toLowerCase()))
        .map((st) => ({ name: st.name || st.email, email: st.email, batch: st.batch || "" }));

      return jsonResponse({
        ok: true,
        assessment: asm,
        submissions: subs,
        pending_students: pendingStudents,
      });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }

  // REVIEW SUBMISSION: optional score + short feedback note -> status='Reviewed'
  if (path === "/api/faculty/custom-assessments/review" && request.method === "POST") {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "faculty" && auth.role !== "admin") {
      return jsonResponse({ ok: false, error: "Faculty access required" }, 401);
    }
    if (!isD1Enabled(env)) return jsonResponse({ ok: false, error: "Cloudflare D1 is required." }, 503);
    try {
      await ensureGeoTables(env);
      const body = await request.json();
      const subId = String(body.submission_id || "").trim();
      if (!subId) return jsonResponse({ ok: false, error: "Missing submission_id." }, 400);

      const sub = await env.DB.prepare(
        `SELECT s.id, s.max_score, a.faculty_email
         FROM custom_assessment_submissions s
         LEFT JOIN custom_assessments a ON a.id = s.assessment_id
         WHERE s.id = ? LIMIT 1`
      ).bind(subId).first();
      if (!sub) return jsonResponse({ ok: false, error: "Submission not found." }, 404);
      const isGeneric = !auth.email || auth.email === "faculty@quantumlearnings.in" || auth.role === "admin";
      if (!isGeneric && sub.faculty_email && String(sub.faculty_email).trim().toLowerCase() !== String(auth.email || "").trim().toLowerCase()) {
        return jsonResponse({ ok: false, error: "You can only review submissions for assessments you created." }, 403);
      }

      const maxScore = Number(sub.max_score || 100);
      let scoreVal = null;
      if (body.score !== undefined && body.score !== null && String(body.score).trim() !== "") {
        const parsed = Number(body.score);
        if (!Number.isFinite(parsed) || parsed < 0 || parsed > maxScore) {
          return jsonResponse({ ok: false, error: `Score must be between 0 and ${maxScore}.` }, 400);
        }
        scoreVal = Math.round(parsed * 10) / 10;
      }

      const feedback = String(body.faculty_feedback || "").trim().slice(0, 1500);
      const now = istNowStr();
      const reviewer = String(auth.email || auth.role || "faculty").trim().toLowerCase();

      await env.DB.prepare(
        `UPDATE custom_assessment_submissions
         SET status='Reviewed', score=?, faculty_feedback=?, reviewed_by=?, reviewed_at=?, updated_at=?
         WHERE id=?`
      ).bind(scoreVal, feedback, reviewer, now, now, subId).run();

      return jsonResponse({
        ok: true,
        status: "Reviewed",
        score: scoreVal,
        faculty_feedback: feedback,
        reviewed_at: now,
        message: "Review saved! The student can now see their status, score & feedback.",
      });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }

  return null;
}
