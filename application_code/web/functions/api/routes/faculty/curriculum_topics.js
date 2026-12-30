import {
  DEFAULT_WEBAPP_URL,
  DEFAULT_PROOF_FOLDER_ID,
  SHEET_TABS,
  getIstParts,
  getIstWeekKey,
  istDateDiffDays,
  summarizeFeedbackRows,
  haversineMeters,
  normalizeGeoConfigRow,
  computeClassroomPin,
  istNowStr,
  makeId,
  jsonResponse,
} from "../../lib/config.js";
import { resolveAuth } from "../../lib/auth.js";
import {
  getGoogleAccessToken,
  sheetsGetValues,
  sheetsAppendRow,
  sheetsUpdateValues,
  sheetsAppendRows,
  ensureSheetTab,
  sheetsUpsertRow,
  sendBrevoEmail,
  pickMcqsForTopic,
} from "../../lib/sheets.js";
import { isD1Enabled, bgMirror, ensureGeoTables, getBatchRowsHybrid } from "../../lib/db.js";


export async function handleFacultyCurriculumTopics(context, url, path, cfg) {
  const { request, env } = context;
  const { owner, repo, workflow, studentSheetId } = cfg;

  if (path === "/api/faculty/topics" && (request.method === "GET" || request.method === "POST")) {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "faculty" && auth.role !== "admin") {
      return jsonResponse({ ok: false, error: "Faculty access required" }, 401);
    }
    try {
      if (request.method === "GET") {
        const isGeneric = !auth.email || auth.email === "faculty@quantumlearnings.in" || auth.role === "admin";
        if (isD1Enabled(env)) {
          await ensureGeoTables(env);
          const tRes = isGeneric
            ? await env.DB.prepare("SELECT id, subject, topic, donor, batch, faculty_email, faculty_name, status, covered_at, assessment_id FROM topics ORDER BY rowid DESC").all()
            : await env.DB.prepare("SELECT id, subject, topic, donor, batch, faculty_email, faculty_name, status, covered_at, assessment_id FROM topics WHERE LOWER(faculty_email) = ? ORDER BY rowid DESC").bind(auth.email.toLowerCase()).all();
          const tRows = tRes.results || [];
          return jsonResponse({
            ok: true,
            topics: tRows.map((r, idx) => ({
              row_index: idx + 2,
              id: r.id || "",
              subject: r.subject || "",
              topic: r.topic || "",
              donor: r.donor || "",
              batch: r.batch || "",
              faculty_email: r.faculty_email || "",
              faculty_name: r.faculty_name || "",
              status: r.status || "Pending",
              covered_at: r.covered_at || "",
              assessment_id: r.assessment_id || "",
            })),
          });
        }
        const accessToken = await getGoogleAccessToken(env);
        await ensureSheetTab(studentSheetId, SHEET_TABS.topics, accessToken);
        const rows = await sheetsGetValues(studentSheetId, "Topics!A2:K", accessToken);
        const topics = rows
          .filter((r) => r[2] && (isGeneric || String(r[5] || "").trim().toLowerCase() === auth.email))
          .map((r, idx) => ({
            row_index: idx + 2,
            id: r[0] || "",
            subject: r[1] || "",
            topic: r[2] || "",
            donor: r[3] || "",
            batch: r[4] || "",
            faculty_email: r[5] || "",
            faculty_name: r[6] || "",
            status: r[7] || "Pending",
            covered_at: r[8] || "",
            assessment_id: r[9] || "",
          }));
        return jsonResponse({ ok: true, topics });
      }
      const accessToken = await getGoogleAccessToken(env);
      await ensureSheetTab(studentSheetId, SHEET_TABS.topics, accessToken);
      const body = await request.json();
      const subject = String(body.subject || "").trim();
      const topic = String(body.topic || "").trim();
      const donor = String(body.donor || "").trim();
      const batch = String(body.batch || "").trim();
      if (!subject || !topic) {
        return jsonResponse({ ok: false, error: "Subject and Topic Name are required." }, 400);
      }
      const id = makeId("TOP");
      const now = istNowStr();
      const fName = String(body.faculty_name || "Faculty");
      await sheetsAppendRow(
        studentSheetId,
        "Topics!A:K",
        [id, subject, topic, donor, batch, auth.email || "", fName, "Pending", "", "", now],
        accessToken
      );
      if (isD1Enabled(env)) {
        await env.DB.prepare(
          `INSERT OR REPLACE INTO topics (id, subject, topic, donor, batch, faculty_email, faculty_name, status, covered_at, assessment_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'Pending', '', '', ?)`
        ).bind(id, subject, topic, donor, batch, auth.email || "", fName, now).run();
      }
      return jsonResponse({ ok: true, id, message: `Topic "${topic}" added under ${subject}.` });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }

  if (path === "/api/faculty/mark-covered" && request.method === "POST") {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "faculty" && auth.role !== "admin") {
      return jsonResponse({ ok: false, error: "Faculty access required" }, 401);
    }
    try {
      const body = await request.json();
      const topicId = String(body.topic_id || "").trim();
      const qCount = Math.min(20, Math.max(15, Number(body.question_count) || 18));
      const accessToken = await getGoogleAccessToken(env);
      await Promise.all([
        ensureSheetTab(studentSheetId, SHEET_TABS.topics, accessToken),
        ensureSheetTab(studentSheetId, SHEET_TABS.assessments, accessToken),
      ]);
      const topicRows = await sheetsGetValues(studentSheetId, "Topics!A2:K", accessToken);
      const idx = topicRows.findIndex((r) => String(r[0] || "").trim() === topicId);
      if (idx === -1) {
        return jsonResponse({ ok: false, error: "Topic not found." }, 404);
      }
      const row = topicRows[idx];
      if (String(row[7] || "").trim().toLowerCase() === "covered" && !body.force) {
        return jsonResponse({ ok: false, error: "This topic is already marked Covered and its assessment has been sent." }, 409);
      }
      const subject = row[1] || "General Tech";
      const topicName = row[2] || "Topic Assessment";
      const donor = row[3] || "";
      const batch = row[4] || "";
      const facultyEmail = row[5] || auth.email || "";
      const facultyName = row[6] || "Faculty";

      const { questions, source } = await pickMcqsForTopic(env, subject, topicName, qCount, accessToken);
      if (!questions.length) {
        return jsonResponse({ ok: false, error: "Could not find or generate MCQs for this topic." }, 500);
      }

      const assessmentId = makeId("ASM");
      const now = istNowStr();
      const title = `${subject}: ${topicName}`;
      const qJson = JSON.stringify(questions);
      await sheetsAppendRow(
        studentSheetId,
        "Assessments!A:L",
        [
          assessmentId,
          topicId,
          subject,
          topicName,
          donor,
          batch,
          facultyEmail,
          facultyName,
          title,
          qJson,
          now,
          "Active",
        ],
        accessToken
      );
      if (isD1Enabled(env)) {
        await env.DB.prepare(
          `INSERT OR REPLACE INTO assessments (id, topic_id, subject, topic, donor, batch, faculty_email, faculty_name, title, questions_json, created_at, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Active')`
        ).bind(assessmentId, topicId, subject, topicName, donor, batch, facultyEmail.toLowerCase(), facultyName, title, qJson, now).run();
      }

      // Mark topic as Covered in Topics sheet (columns H, I, J)
      const sheetRowNum = idx + 2;
      await sheetsUpdateValues(
        studentSheetId,
        `Topics!H${sheetRowNum}:J${sheetRowNum}`,
        [["Covered", now, assessmentId]],
        accessToken
      );
      if (isD1Enabled(env)) {
        await env.DB.prepare(
          `UPDATE topics SET status = 'Covered', covered_at = ?, assessment_id = ? WHERE id = ?`
        ).bind(now, assessmentId, topicId).run();
      }

      // Find students in target Batch (or Donor if batch is blank) — D1 primary, Sheets fallback
      let targetStudents = [];
      if (isD1Enabled(env)) {
        const bKey = String(batch || "").trim().toLowerCase();
        const dKey = String(donor || "").trim().toLowerCase();
        const stuRes = bKey
          ? await env.DB.prepare("SELECT name, email FROM students WHERE LOWER(TRIM(batch)) = ? AND email IS NOT NULL AND TRIM(email) != ''").bind(bKey).all()
          : dKey
            ? await env.DB.prepare("SELECT name, email FROM students WHERE LOWER(TRIM(donor)) = ? AND email IS NOT NULL AND TRIM(email) != ''").bind(dKey).all()
            : { results: [] };
        targetStudents = (stuRes.results || []).map((s) => ({ name: s.name || "Student", email: String(s.email).trim() }));
      } else {
        const stuRows = await sheetsGetValues(studentSheetId, "Sheet1!A2:N", accessToken);
        targetStudents = stuRows
          .filter((r) => {
            const email = String(r[2] || "").trim();
            if (!email) return false;
            if (batch) return String(r[13] || "").trim().toLowerCase() === batch.toLowerCase();
            if (donor) return String(r[5] || "").trim().toLowerCase() === donor.toLowerCase();
            return false;
          })
          .map((r) => ({ name: r[1] || "Student", email: String(r[2] || "").trim() }));
      }

      const portalOrigin = new URL(request.url).origin;
      const emailRes = await sendBrevoEmail(
        env,
        targetStudents,
        `New Topic Assessment Ready: ${topicName} (${subject})`,
        `<div style="font-family:Arial,sans-serif;max-width:600px;margin:auto;padding:20px;border:1px solid #e2e8f0;border-radius:10px;">
          <h2 style="color:#0a558c;margin-top:0;">Topic Completed: ${topicName}</h2>
          <p>Hi Student,</p>
          <p>Your trainer has marked <strong>${topicName}</strong> (Subject: <strong>${subject}</strong>) as completed.</p>
          <p>An assessment with <strong>${questions.length} MCQs</strong> has been automatically assigned to your account.</p>
          <p style="margin:22px 0;">
            <a href="${portalOrigin}/#/student/assessments" style="background:#0a558c;color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:bold;">Take Assessment Now</a>
          </p>
          <p style="color:#64748b;font-size:12px;">Best regards,<br/>Quantum Learnings Placement &amp; Training Team</p>
        </div>`
      );

      return jsonResponse({
        ok: true,
        assessment_id: assessmentId,
        question_count: questions.length,
        source,
        students_notified: emailRes.sent,
        target_students: targetStudents.length,
        email_status: emailRes,
        message: `Marked "${topicName}" covered! Generated ${questions.length} MCQs (${source}) and emailed ${emailRes.sent}/${targetStudents.length} students.`,
      });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }

  if (path === "/api/faculty/results" && request.method === "GET") {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "faculty" && auth.role !== "admin") {
      return jsonResponse({ ok: false, error: "Faculty access required" }, 401);
    }
    try {
      if (isD1Enabled(env)) {
        const isGeneric = !auth.email || auth.email === "faculty@quantumlearnings.in" || auth.role === "admin";
        const [asmRes, resRes, stuRes] = await Promise.all([
          env.DB.prepare(
            isGeneric
              ? "SELECT id, subject, topic, donor, batch, faculty_email, faculty_name, title, created_at FROM assessments ORDER BY rowid DESC"
              : "SELECT id, subject, topic, donor, batch, faculty_email, faculty_name, title, created_at FROM assessments WHERE LOWER(faculty_email) = ? ORDER BY rowid DESC"
          ).bind(...(isGeneric ? [] : [auth.email.toLowerCase()])).all(),
          env.DB.prepare("SELECT submitted_at, assessment_id, student_email, student_name, score, total, percentage, status FROM assessment_results ORDER BY id DESC").all(),
          env.DB.prepare("SELECT email, batch, donor FROM students").all(),
        ]);
        const assessments = (asmRes.results || [])
          .map((a) => {
            const batch = a.batch || "";
            const donor = a.donor || "";
            const submissions = (resRes.results || [])
              .filter((r) => r.assessment_id === a.id)
              .map((r) => ({
                submitted_at: r.submitted_at,
                email: r.student_email,
                name: r.student_name,
                score: Number(r.score || 0),
                total: Number(r.total || 0),
                percentage: Number(r.percentage || 0),
                status: r.status || "Completed",
              }));
            const expectedCount = (stuRes.results || []).filter((s) => {
              if (batch) return String(s.batch || "").trim().toLowerCase() === batch.toLowerCase();
              if (donor) return String(s.donor || "").trim().toLowerCase() === donor.toLowerCase();
              return false;
            }).length;
            return {
              id: a.id,
              subject: a.subject,
              topic: a.topic,
              donor,
              batch,
              title: a.title,
              created_at: a.created_at,
              expected_students: expectedCount,
              attended_count: submissions.length,
              submissions,
            };
          });
        return jsonResponse({ ok: true, assessments });
      }
      const accessToken = await getGoogleAccessToken(env);
      await Promise.all([
        ensureSheetTab(studentSheetId, SHEET_TABS.assessments, accessToken),
        ensureSheetTab(studentSheetId, SHEET_TABS.results, accessToken),
      ]);
      const [assessRows, resRows, stuRows] = await Promise.all([
        sheetsGetValues(studentSheetId, "Assessments!A2:L", accessToken),
        sheetsGetValues(studentSheetId, "AssessmentResults!A2:M", accessToken),
        sheetsGetValues(studentSheetId, "Sheet1!A2:N", accessToken),
      ]);
      const isGeneric = !auth.email || auth.email === "faculty@quantumlearnings.in" || auth.role === "admin";
      const assessments = assessRows
        .filter((r) => r[0] && (isGeneric || String(r[6] || "").trim().toLowerCase() === auth.email))
        .reverse()
        .map((a) => {
          const aid = a[0];
          const batch = a[5] || "";
          const donor = a[4] || "";
          const submissions = resRows
            .filter((r) => String(r[1] || "").trim() === aid)
            .map((r) => ({
              submitted_at: r[0],
              email: r[5],
              name: r[6],
              score: Number(r[9] || 0),
              total: Number(r[10] || 0),
              percentage: Number(r[11] || 0),
              status: r[12] || "Completed",
            }));
          const expectedCount = stuRows.filter((s) => {
            if (!s[2]) return false;
            if (batch) return String(s[13] || "").trim().toLowerCase() === batch.toLowerCase();
            if (donor) return String(s[5] || "").trim().toLowerCase() === donor.toLowerCase();
            return false;
          }).length;
          return {
            id: aid,
            subject: a[2],
            topic: a[3],
            donor,
            batch,
            title: a[8],
            created_at: a[10],
            expected_students: expectedCount,
            attended_count: submissions.length,
            submissions,
          };
        });
      return jsonResponse({ ok: true, assessments });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }

  // =========================================================================
  // STUDENT LMS ENDPOINTS (Topic Assessments, Submit Score, My Applications)
  // =========================================================================
  // STUDENT LMS ENDPOINTS (D1 Fast Path + Sheets Fallback)
  // =========================================================================

  if (path === "/api/faculty/curriculum" && request.method === "GET") {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "faculty" && auth.role !== "admin") {
      return jsonResponse({ ok: false, error: "Faculty access required" }, 401);
    }
    if (!isD1Enabled(env)) return jsonResponse({ ok: true, items: [] });
    try {
      await ensureGeoTables(env);
      const isGeneric = !auth.email || auth.email === "faculty@quantumlearnings.in" || auth.role === "admin";
      const batchFilter = String(url.searchParams.get("batch") || "").trim().toLowerCase();
      let sql = "SELECT id, batch_name, donor, course_name, main_topic, subtopic_name, faculty_email, faculty_name, status, completion_pct, covered_at, assessment_id FROM curriculum_subtopics";
      const binds = [];
      const conds = [];
      if (!isGeneric) { conds.push("LOWER(faculty_email) = ?"); binds.push(auth.email.toLowerCase()); }
      if (batchFilter) { conds.push("LOWER(batch_name) = ?"); binds.push(batchFilter); }
      if (conds.length) sql += " WHERE " + conds.join(" AND ");
      sql += " ORDER BY course_name ASC, batch_name ASC, main_topic ASC, rowid ASC";
      const res = await env.DB.prepare(sql).bind(...binds).all();
      return jsonResponse({ ok: true, items: res.results || [] });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }

  if (path === "/api/faculty/curriculum-mark-covered" && request.method === "POST") {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "faculty" && auth.role !== "admin") {
      return jsonResponse({ ok: false, error: "Faculty access required" }, 401);
    }
    if (!isD1Enabled(env)) return jsonResponse({ ok: false, error: "Cloudflare D1 is required." }, 503);
    try {
      await ensureGeoTables(env);
      const body = await request.json();
      const subId = String(body.id || "").trim();
      const row = await env.DB.prepare("SELECT * FROM curriculum_subtopics WHERE id = ? LIMIT 1").bind(subId).first();
      if (!row) return jsonResponse({ ok: false, error: "Subtopic not found." }, 404);
      if (row.status === "Covered" && row.assessment_id) {
        return jsonResponse({ ok: false, error: "Subtopic is already marked Covered and its test is live." }, 409);
      }

      // Try Google Sheets token gracefully — if unavailable/expired, pickMcqsForTopic still generates via LLM!
      let accessToken = null;
      if (env.GOOGLE_SERVICE_ACCOUNT_JSON) {
        try {
          accessToken = await getGoogleAccessToken(env);
        } catch {
          accessToken = null;
        }
      }
      const subjectLabel = `${row.course_name} — ${row.main_topic}`;
      const { questions, source } = await pickMcqsForTopic(env, row.main_topic || row.course_name, row.subtopic_name, 15, accessToken);
      if (!questions.length) {
        return jsonResponse({ ok: false, error: "Could not find matching MCQs in the Central Repository or generate them via AI right now. Please retry shortly." }, 503);
      }

      const assessmentId = makeId("ASM");
      const now = istNowStr();
      const title = `${row.main_topic}: ${row.subtopic_name}`;
      const qJson = JSON.stringify(questions);
      await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO assessments (id, topic_id, subject, topic, donor, batch, faculty_email, faculty_name, title, questions_json, created_at, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Active')`
        ).bind(assessmentId, row.id, subjectLabel, row.subtopic_name, row.donor || "", row.batch_name, row.faculty_email || "", row.faculty_name || "", title, qJson, now),
        env.DB.prepare("UPDATE curriculum_subtopics SET status='Covered', covered_at=?, assessment_id=? WHERE id=?")
          .bind(now, assessmentId, row.id),
      ]);

      // Mirror generated assessment to Google Sheets in the background (non-blocking)
      if (accessToken) {
        bgMirror(
          context,
          (async () => {
            await ensureSheetTab(studentSheetId, SHEET_TABS.assessments, accessToken);
            await sheetsAppendRow(
              studentSheetId,
              "Assessments!A:L",
              [assessmentId, row.id, subjectLabel, row.subtopic_name, row.donor || "", row.batch_name, row.faculty_email || "", row.faculty_name || "", title, qJson, now, "Active"],
              accessToken
            );
          })()
        );
      }

      // Notify batch students via Brevo email (matching manual mark-covered behavior)
      let emailRes = { sent: 0 };
      let targetCount = 0;
      try {
        const bKey = String(row.batch_name || "").trim().toLowerCase();
        const dKey = String(row.donor || "").trim().toLowerCase();
        const stuRes = bKey
          ? await env.DB.prepare("SELECT name, email FROM students WHERE LOWER(TRIM(batch)) = ? AND email IS NOT NULL AND TRIM(email) != ''").bind(bKey).all()
          : dKey
            ? await env.DB.prepare("SELECT name, email FROM students WHERE LOWER(TRIM(donor)) = ? AND email IS NOT NULL AND TRIM(email) != ''").bind(dKey).all()
            : { results: [] };
        const targetStudents = (stuRes.results || []).map((s) => ({ name: s.name || "Student", email: String(s.email).trim() }));
        targetCount = targetStudents.length;
        if (targetStudents.length) {
          const portalOrigin = new URL(request.url).origin;
          const safeSub = String(row.subtopic_name || "").replace(/</g, "&lt;");
          const safeMain = String(row.main_topic || row.course_name || "").replace(/</g, "&lt;");
          emailRes = await sendBrevoEmail(
            env,
            targetStudents,
            `New Topic Assessment Ready: ${row.subtopic_name} (${row.main_topic || row.course_name})`,
            `<div style="font-family:Arial,sans-serif;max-width:600px;margin:auto;padding:20px;border:1px solid #e2e8f0;border-radius:10px;">
              <h2 style="color:#0a558c;margin-top:0;">Topic Completed: ${safeSub}</h2>
              <p>Hi Student,</p>
              <p>Your trainer has marked <strong>${safeSub}</strong> (Topic: <strong>${safeMain}</strong>) as completed.</p>
              <p>An assessment with <strong>${questions.length} MCQs</strong> has been automatically assigned to your account.</p>
              <p style="margin:22px 0;">
                <a href="${portalOrigin}/#/student/assessments" style="background:#0a558c;color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:bold;">Take Assessment Now</a>
              </p>
              <p style="color:#64748b;font-size:12px;">Best regards,<br/>Quantum Learnings Placement &amp; Training Team</p>
            </div>`
          );
        }
      } catch { /* non-fatal email notification */ }

      return jsonResponse({
        ok: true,
        assessment_id: assessmentId,
        question_count: questions.length,
        source,
        students_notified: emailRes.sent || 0,
        target_students: targetCount,
        message: `Marked "${row.subtopic_name}" Covered! Generated ${questions.length} MCQs (${source})${targetCount ? ` & emailed ${emailRes.sent || 0}/${targetCount} student(s)` : ""}.`,
      });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }

  // CSR Daily Batch Classroom Photo Proof (list + upload)

  // =========================================================================
  // COMPLETED TOPICS LOG (Faculty Dashboard — Today + Previous Days)
  // =========================================================================
  if (path === "/api/faculty/completed-topics" && request.method === "GET") {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "faculty" && auth.role !== "admin") {
      return jsonResponse({ ok: false, error: "Faculty access required" }, 401);
    }
    try {
      const todayStr = getIstParts().dateStr;
      const batchFilter = String(url.searchParams.get("batch") || "").trim().toLowerCase();
      const daysParam = String(url.searchParams.get("days") || "all").trim().toLowerCase();
      const isGeneric = !auth.email || auth.email === "faculty@quantumlearnings.in" || auth.role === "admin";
      if (!isD1Enabled(env)) {
        return jsonResponse({ ok: true, today_date: todayStr, batches: [], counts: { today: 0, d7: 0, d15: 0, d30: 0, all: 0 }, items: [] });
      }
      await ensureGeoTables(env);
      const facEmail = String(auth.email || "").trim().toLowerCase();

      const batRes = isGeneric
        ? await env.DB.prepare("SELECT name FROM batches WHERE name IS NOT NULL AND TRIM(name) != '' ORDER BY name ASC").all()
        : await env.DB.prepare("SELECT name FROM batches WHERE LOWER(faculty_email) = ? ORDER BY name ASC").bind(facEmail).all();
      const assignedBatches = (batRes.results || []).map((r) => String(r.name || "").trim()).filter(Boolean);
      const assignedSet = new Set(assignedBatches.map((b) => b.toLowerCase()));

      const [currRes, topRes] = await Promise.all([
        env.DB.prepare(
          `SELECT id, batch_name, donor, course_name, main_topic, subtopic_name, faculty_email, faculty_name, covered_at, assessment_id
           FROM curriculum_subtopics
           WHERE LOWER(COALESCE(status,'')) = 'covered'
           ORDER BY covered_at DESC LIMIT 400`
        ).all().catch(() => ({ results: [] })),
        env.DB.prepare(
          `SELECT id, subject, topic, donor, batch, faculty_email, faculty_name, covered_at, assessment_id
           FROM topics
           WHERE LOWER(COALESCE(status,'')) = 'covered'
           ORDER BY covered_at DESC LIMIT 200`
        ).all().catch(() => ({ results: [] })),
      ]);

      const batchNamesSet = new Set(assignedBatches);
      const allItems = [];
      for (const r of currRes.results || []) {
        const bName = String(r.batch_name || "").trim();
        const fMail = String(r.faculty_email || "").trim().toLowerCase();
        if (!isGeneric && fMail !== facEmail && !assignedSet.has(bName.toLowerCase())) continue;
        if (bName) batchNamesSet.add(bName);
        if (batchFilter && bName.toLowerCase() !== batchFilter) continue;
        const coveredAt = String(r.covered_at || "").trim();
        const dateStr = /^\d{4}-\d{2}-\d{2}/.test(coveredAt) ? coveredAt.slice(0, 10) : "";
        allItems.push({
          id: r.id || "",
          source: "curriculum",
          course: r.course_name || "",
          main_topic: r.main_topic || "",
          title: r.subtopic_name || "",
          batch: bName,
          faculty_name: r.faculty_name || "",
          covered_at: coveredAt,
          date_str: dateStr,
          days_ago: dateStr ? istDateDiffDays(dateStr, todayStr) : null,
          assessment_id: r.assessment_id || "",
        });
      }
      for (const r of topRes.results || []) {
        const bName = String(r.batch || "").trim();
        const fMail = String(r.faculty_email || "").trim().toLowerCase();
        if (!isGeneric && fMail !== facEmail && !assignedSet.has(bName.toLowerCase())) continue;
        if (bName) batchNamesSet.add(bName);
        if (batchFilter && bName.toLowerCase() !== batchFilter) continue;
        const coveredAt = String(r.covered_at || "").trim();
        const dateStr = /^\d{4}-\d{2}-\d{2}/.test(coveredAt) ? coveredAt.slice(0, 10) : "";
        allItems.push({
          id: r.id || "",
          source: "custom",
          course: r.subject || "Custom",
          main_topic: r.subject || "Extra Session",
          title: r.topic || "",
          batch: bName,
          faculty_name: r.faculty_name || "",
          covered_at: coveredAt,
          date_str: dateStr,
          days_ago: dateStr ? istDateDiffDays(dateStr, todayStr) : null,
          assessment_id: r.assessment_id || "",
        });
      }

      allItems.sort((a, b) => String(b.covered_at || "").localeCompare(String(a.covered_at || "")));

      const counts = {
        today: allItems.filter((x) => x.days_ago === 0).length,
        d7: allItems.filter((x) => x.days_ago !== null && x.days_ago >= 0 && x.days_ago <= 7).length,
        d15: allItems.filter((x) => x.days_ago !== null && x.days_ago >= 0 && x.days_ago <= 15).length,
        d30: allItems.filter((x) => x.days_ago !== null && x.days_ago >= 0 && x.days_ago <= 30).length,
        all: allItems.length,
      };

      const filtered = allItems.filter((x) => {
        if (daysParam === "today" || daysParam === "0") return x.days_ago === 0;
        if (daysParam === "7") return x.days_ago !== null && x.days_ago >= 0 && x.days_ago <= 7;
        if (daysParam === "15") return x.days_ago !== null && x.days_ago >= 0 && x.days_ago <= 15;
        if (daysParam === "30") return x.days_ago !== null && x.days_ago >= 0 && x.days_ago <= 30;
        return true;
      });

      return jsonResponse({
        ok: true,
        today_date: todayStr,
        batches: [...batchNamesSet].sort(),
        counts,
        items: filtered.slice(0, 350),
      });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }

  return null;
}
