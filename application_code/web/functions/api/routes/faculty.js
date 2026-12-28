import {
  DEFAULT_WEBAPP_URL,
  DEFAULT_PROOF_FOLDER_ID,
  SHEET_TABS,
  getIstParts,
  getIstWeekKey,
  summarizeFeedbackRows,
  haversineMeters,
  normalizeGeoConfigRow,
  computeClassroomPin,
  istNowStr,
  makeId,
  jsonResponse,
} from "../lib/config.js";
import { resolveAuth } from "../lib/auth.js";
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
} from "../lib/sheets.js";
import { isD1Enabled, bgMirror, ensureGeoTables, getBatchRowsHybrid } from "../lib/db.js";

export async function handleFacultyRoutes(context, url, path, cfg) {
  const { request, env } = context;
  const { owner, repo, workflow, studentSheetId } = cfg;

  if (path === "/api/faculty/dashboard" && request.method === "GET") {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "faculty" && auth.role !== "admin") {
      return jsonResponse({ ok: false, error: "Faculty access required" }, 401);
    }
    try {
      const isGeneric = !auth.email || auth.email === "faculty@quantumlearnings.in" || auth.role === "admin";
      if (isD1Enabled(env)) {
        await ensureGeoTables(env);
        const [batRes, topRes, currRes, stuRes, asmRes] = await Promise.all([
          env.DB.prepare("SELECT * FROM batches ORDER BY created_at DESC").all(),
          env.DB.prepare("SELECT faculty_email, status FROM topics").all(),
          env.DB.prepare("SELECT faculty_email, status FROM curriculum_subtopics").all().catch(() => ({ results: [] })),
          env.DB.prepare("SELECT email, batch FROM students").all(),
          env.DB.prepare("SELECT id, faculty_email FROM assessments").all(),
        ]);
        const batRows = batRes.results || [];
        if (batRows.length > 0) {
          const stuRows = stuRes.results || [];
          const countByBatch = {};
          for (const s of stuRows) {
            const b = String(s.batch || "").trim().toLowerCase();
            if (s.email && b) countByBatch[b] = (countByBatch[b] || 0) + 1;
          }
          const myBatches = batRows
            .filter((r) => r.name && (isGeneric || String(r.faculty_email || "").trim().toLowerCase() === auth.email))
            .map((r) => ({
              id: r.id,
              name: r.name,
              donor: r.donor,
              faculty_email: r.faculty_email,
              faculty_name: r.faculty_name,
              start_date: r.start_date,
              student_count: countByBatch[String(r.name || "").trim().toLowerCase()] || 0,
            }));
          const myTopics = (topRes.results || []).filter((r) => isGeneric || String(r.faculty_email || "").trim().toLowerCase() === auth.email);
          const myCurr = (currRes.results || []).filter((r) => isGeneric || String(r.faculty_email || "").trim().toLowerCase() === auth.email);
          const allMyTopics = [...myTopics, ...myCurr];
          const myAssessments = (asmRes.results || []).filter((r) => isGeneric || String(r.faculty_email || "").trim().toLowerCase() === auth.email);
          const batchNames = new Set(myBatches.map((b) => b.name.toLowerCase()));
          const myStudents = stuRows.filter((r) => r.email && (isGeneric || batchNames.has(String(r.batch || "").trim().toLowerCase())));
          return jsonResponse({
            ok: true,
            batches: myBatches,
            stats: {
              batches: myBatches.length,
              students: myStudents.length,
              topics_total: allMyTopics.length,
              topics_covered: allMyTopics.filter((r) => String(r.status || "").toLowerCase() === "covered").length,
              assessments: myAssessments.length,
            },
          });
        }
      }
      const accessToken = await getGoogleAccessToken(env);
      await Promise.all([
        ensureSheetTab(studentSheetId, SHEET_TABS.batches, accessToken),
        ensureSheetTab(studentSheetId, SHEET_TABS.topics, accessToken),
        ensureSheetTab(studentSheetId, SHEET_TABS.assessments, accessToken),
      ]);
      const [batchRows, topicRows, stuRows, assessRows] = await Promise.all([
        sheetsGetValues(studentSheetId, "Batches!A2:H", accessToken),
        sheetsGetValues(studentSheetId, "Topics!A2:K", accessToken),
        sheetsGetValues(studentSheetId, "Sheet1!A2:N", accessToken),
        sheetsGetValues(studentSheetId, "Assessments!A2:L", accessToken),
      ]);
      const countByBatch = {};
      for (const s of stuRows) {
        const b = String(s[13] || "").trim().toLowerCase();
        if (s[2] && b) countByBatch[b] = (countByBatch[b] || 0) + 1;
      }
      const myBatches = batchRows
        .filter((r) => r[1] && (isGeneric || String(r[3] || "").trim().toLowerCase() === auth.email))
        .map((r) => ({
          id: r[0],
          name: r[1],
          donor: r[2],
          faculty_email: r[3],
          faculty_name: r[4],
          start_date: r[5],
          student_count: countByBatch[String(r[1] || "").trim().toLowerCase()] || 0,
        }));
      const myTopics = topicRows.filter((r) => r[2] && (isGeneric || String(r[5] || "").trim().toLowerCase() === auth.email));
      const myAssessments = assessRows.filter((r) => r[0] && (isGeneric || String(r[6] || "").trim().toLowerCase() === auth.email));
      const batchNames = new Set(myBatches.map((b) => b.name.toLowerCase()));
      const myStudents = stuRows.filter(
        (r) => r[2] && (isGeneric || batchNames.has(String(r[13] || "").trim().toLowerCase()))
      );
      return jsonResponse({
        ok: true,
        batches: myBatches,
        stats: {
          batches: myBatches.length,
          students: myStudents.length,
          topics_total: myTopics.length,
          topics_covered: myTopics.filter((r) => String(r[7] || "").toLowerCase() === "covered").length,
          assessments: myAssessments.length,
        },
      });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }

  if (path === "/api/faculty/attendance" && (request.method === "GET" || request.method === "POST")) {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "faculty" && auth.role !== "admin") {
      return jsonResponse({ ok: false, error: "Faculty access required" }, 401);
    }
    try {
      if (request.method === "GET") {
        const batch = String(url.searchParams.get("batch") || "").trim();
        const donor = String(url.searchParams.get("donor") || "").trim();
        const attDate = String(url.searchParams.get("date") || getIstParts().dateStr).trim();
        if (isD1Enabled(env)) {
          await ensureGeoTables(env);
          const [stuRes, attRes, geoCfgRow, geoAttRes] = await Promise.all([
            env.DB.prepare("SELECT name, email, donor, batch FROM students ORDER BY name ASC").all(),
            env.DB.prepare("SELECT att_date, batch, donor, student_email, student_name, status, marked_at FROM attendance ORDER BY id DESC LIMIT 50").all(),
            batch ? env.DB.prepare("SELECT * FROM batch_geofences WHERE LOWER(batch_name) = ? LIMIT 1").bind(batch.toLowerCase()).first() : Promise.resolve(null),
            batch ? env.DB.prepare("SELECT * FROM geo_attendance WHERE att_date = ? AND LOWER(batch_name) = ?").bind(attDate, batch.toLowerCase()).all() : Promise.resolve({ results: [] }),
          ]);
          const geoByEmail = new Map();
          let facultyGeo = null;
          for (const g of geoAttRes.results || []) {
            const em = String(g.user_email || "").trim().toLowerCase();
            if (g.role === "faculty") {
              if (!facultyGeo || em === (auth.email || "").toLowerCase()) facultyGeo = g;
            } else {
              geoByEmail.set(em, g);
            }
          }
          const students = (stuRes.results || [])
            .filter((r) => {
              if (!r.email) return false;
              if (batch && String(r.batch || "").trim().toLowerCase() !== batch.toLowerCase()) return false;
              if (donor && String(r.donor || "").trim().toLowerCase() !== donor.toLowerCase()) return false;
              return true;
            })
            .map((r) => {
              const em = String(r.email || "").trim().toLowerCase();
              const g = geoByEmail.get(em) || null;
              return {
                name: r.name || "",
                email: r.email || "",
                donor: r.donor || "",
                batch: r.batch || "",
                geo: g
                  ? {
                      check_in_at: g.check_in_at || "",
                      check_in_dist_m: g.check_in_dist_m ?? null,
                      check_out_at: g.check_out_at || "",
                      check_out_dist_m: g.check_out_dist_m ?? null,
                      status: g.status || "Absent",
                      source: g.source || "GPS",
                    }
                  : null,
              };
            });
          const history = (attRes.results || [])
            .filter((r) => !batch || String(r.batch || "").trim().toLowerCase() === batch.toLowerCase())
            .map((r) => ({ date: r.att_date, batch: r.batch, donor: r.donor, email: r.student_email, name: r.student_name, status: r.status, marked_at: r.marked_at }));
          return jsonResponse({ ok: true, date: attDate, students, history, faculty_geo: facultyGeo, geofence: geoCfgRow ? normalizeGeoConfigRow(geoCfgRow) : null });
        }
        const accessToken = await getGoogleAccessToken(env);
        await ensureSheetTab(studentSheetId, SHEET_TABS.attendance, accessToken);
        const [stuRows, attRows] = await Promise.all([
          sheetsGetValues(studentSheetId, "Sheet1!A2:N", accessToken),
          sheetsGetValues(studentSheetId, "Attendance!A2:H", accessToken),
        ]);
        const geoByEmail = new Map();
        const boundByEmail = new Map();
        let blockedAttempts = [];
        let facultyGeo = null;
        let geofence = null;
        if (isD1Enabled(env) && batch) {
          await ensureGeoTables(env);
          const [geoCfgRow, geoAttRes, devRes, blockedRes] = await Promise.all([
            env.DB.prepare("SELECT * FROM batch_geofences WHERE LOWER(batch_name) = ? LIMIT 1")
              .bind(batch.toLowerCase()).first(),
            env.DB.prepare("SELECT * FROM geo_attendance WHERE att_date = ? AND LOWER(batch_name) = ?")
              .bind(attDate, batch.toLowerCase()).all(),
            env.DB.prepare("SELECT user_email, device_label, bound_at FROM student_devices").all(),
            env.DB.prepare(
              `SELECT user_email, slot, event_type, reason, device_label, created_at FROM geo_device_logs
               WHERE att_date = ? AND LOWER(batch_name) = ? AND event_type LIKE 'BLOCKED_%'
               ORDER BY id DESC LIMIT 25`
            ).bind(attDate, batch.toLowerCase()).all(),
          ]);
          geofence = geoCfgRow ? normalizeGeoConfigRow(geoCfgRow) : null;
          for (const g of geoAttRes.results || []) {
            const em = String(g.user_email || "").trim().toLowerCase();
            if (g.role === "faculty") {
              if (!facultyGeo || em === (auth.email || "").toLowerCase()) facultyGeo = g;
            } else {
              geoByEmail.set(em, g);
            }
          }
          for (const d of devRes.results || []) {
            boundByEmail.set(String(d.user_email || "").trim().toLowerCase(), d);
          }
          blockedAttempts = blockedRes.results || [];
        }
        const students = stuRows
          .filter((r) => {
            if (!r[2]) return false;
            if (batch && String(r[13] || "").trim().toLowerCase() !== batch.toLowerCase()) return false;
            if (donor && String(r[5] || "").trim().toLowerCase() !== donor.toLowerCase()) return false;
            return true;
          })
          .map((r) => {
            const em = String(r[2] || "").trim().toLowerCase();
            const g = geoByEmail.get(em) || null;
            const dev = boundByEmail.get(em) || null;
            return {
              name: r[1] || "",
              email: r[2] || "",
              donor: r[5] || "",
              batch: r[13] || "",
              device_bound: Boolean(dev),
              device_label: dev?.device_label || "",
              geo: g
                ? {
                    check_in_at: g.check_in_at || "",
                    check_in_dist_m: g.check_in_dist_m ?? null,
                    check_out_at: g.check_out_at || "",
                    check_out_dist_m: g.check_out_dist_m ?? null,
                    status: g.status || "Absent",
                    source: g.source || "GPS",
                  }
                : null,
            };
          });
        const history = attRows
          .filter((r) => r[0] && (!batch || String(r[1] || "").trim().toLowerCase() === batch.toLowerCase()))
          .slice(-50)
          .reverse()
          .map((r) => ({ date: r[0], batch: r[1], donor: r[2], email: r[4], name: r[5], status: r[6], marked_at: r[7] }));
        return jsonResponse({ ok: true, date: attDate, students, history, faculty_geo: facultyGeo, geofence, blocked_attempts: blockedAttempts });
      }
      const body = await request.json();
      const date = String(body.date || getIstParts().dateStr).trim();
      const batch = String(body.batch || "").trim();
      const donor = String(body.donor || "").trim();
      const records = Array.isArray(body.records) ? body.records : [];
      if (!batch || !records.length) {
        return jsonResponse({ ok: false, error: "Batch and student attendance records are required." }, 400);
      }
      const now = istNowStr();
      const rows = records.map((rec) => [
        date,
        batch,
        donor,
        auth.email || "faculty@quantumlearnings.in",
        String(rec.email || "").trim().toLowerCase(),
        String(rec.name || "").trim(),
        String(rec.status || "Present").trim(),
        now,
      ]);
      if (isD1Enabled(env)) {
        await ensureGeoTables(env);
        if (auth.role === "faculty") {
          const proofRow = await env.DB.prepare(
            `SELECT id FROM batch_daily_photos
             WHERE LOWER(batch_name) = ? AND att_date = ? AND lat IS NOT NULL AND lng IS NOT NULL
             LIMIT 1`
          ).bind(batch.toLowerCase(), date).first();
          if (!proofRow) {
            return jsonResponse(
              {
                ok: false,
                code: "GEO_PHOTO_REQUIRED",
                error: "Mandatory CSR Proof Missing: Upload at least 1 geotagged classroom photo (with GPS location) for this batch and date before saving attendance.",
              },
              400
            );
          }
        }
        const stmts = [];
        for (const rec of records) {
          const email = String(rec.email || "").trim().toLowerCase();
          const name = String(rec.name || "").trim();
          const status = String(rec.status || "Absent").trim();
          stmts.push(
            env.DB.prepare(
              `INSERT INTO geo_attendance (att_date, batch_name, donor, user_email, user_name, role, status, source, updated_at)
               VALUES (?, ?, ?, ?, ?, 'student', ?, 'Manual', ?)
               ON CONFLICT(att_date, batch_name, user_email)
               DO UPDATE SET status = excluded.status, source = 'Manual', updated_at = excluded.updated_at`
            ).bind(date, batch, donor, email, name, status, now)
          );
          stmts.push(
            env.DB.prepare(
              `INSERT INTO attendance (att_date, batch, donor, faculty_email, student_email, student_name, status, marked_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
            ).bind(date, batch, donor, auth.email || "faculty@quantumlearnings.in", email, name, status, now)
          );
        }
        for (let i = 0; i < stmts.length; i += 50) {
          await env.DB.batch(stmts.slice(i, i + 50));
        }
        if (env.GOOGLE_SERVICE_ACCOUNT_JSON) {
          bgMirror(
            context,
            (async () => {
              const accessToken = await getGoogleAccessToken(env);
              await ensureSheetTab(studentSheetId, SHEET_TABS.attendance, accessToken);
              await sheetsAppendRows(studentSheetId, "Attendance!A:H", rows, accessToken);
              // Also upsert clean 1-row-per-student-per-day into GeoAttendance
              for (const rec of records) {
                const email = String(rec.email || "").trim().toLowerCase();
                const g = await env.DB.prepare(
                  "SELECT * FROM geo_attendance WHERE att_date = ? AND LOWER(batch_name) = ? AND LOWER(user_email) = ? LIMIT 1"
                ).bind(date, batch.toLowerCase(), email).first();
                if (g) {
                  await sheetsUpsertRow(
                    studentSheetId,
                    SHEET_TABS.geoAttendance,
                    [0, 1, 3],
                    [g.att_date, g.batch_name, g.user_email],
                    [
                      g.att_date, g.batch_name, g.donor || donor, g.user_email, g.user_name || "", g.role || "student",
                      g.check_in_at || "", g.check_in_dist_m ?? "", g.check_out_at || "", g.check_out_dist_m ?? "",
                      g.status, g.source, g.updated_at,
                    ],
                    accessToken
                  );
                }
              }
            })()
          );
        }
      } else {
        const accessToken = await getGoogleAccessToken(env);
        await ensureSheetTab(studentSheetId, SHEET_TABS.attendance, accessToken);
        await sheetsAppendRows(studentSheetId, "Attendance!A:H", rows, accessToken);
      }
      return jsonResponse({ ok: true, saved: rows.length, message: `Attendance saved for ${rows.length} students (${date}).` });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }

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

      // Find students in target Batch (or Donor if batch is blank)
      const stuRows = await sheetsGetValues(studentSheetId, "Sheet1!A2:N", accessToken);
      const targetStudents = stuRows
        .filter((r) => {
          const email = String(r[2] || "").trim();
          if (!email) return false;
          if (batch) return String(r[13] || "").trim().toLowerCase() === batch.toLowerCase();
          if (donor) return String(r[5] || "").trim().toLowerCase() === donor.toLowerCase();
          return false;
        })
        .map((r) => ({ name: r[1] || "Student", email: String(r[2] || "").trim() }));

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

  if (path === "/api/faculty/classroom-pin" && request.method === "GET") {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "faculty" && auth.role !== "admin") {
      return jsonResponse({ ok: false, error: "Faculty access required" }, 401);
    }
    if (!isD1Enabled(env)) return jsonResponse({ ok: false, error: "D1 required" }, 503);
    try {
      await ensureGeoTables(env);
      const batch = String(url.searchParams.get("batch") || "").trim();
      if (!batch) return jsonResponse({ ok: false, error: "batch query param required" }, 400);
      const row = await env.DB.prepare("SELECT batch_name, require_pin, pin_secret, geo_enabled FROM batch_geofences WHERE LOWER(batch_name) = ? LIMIT 1")
        .bind(batch.toLowerCase()).first();
      if (!row || Number(row.require_pin) !== 1 || !row.pin_secret) {
        return jsonResponse({ ok: true, require_pin: false, pin: null, expires_in_sec: 0 });
      }
      const nowMs = Date.now();
      const pin = await computeClassroomPin(row.batch_name, row.pin_secret, nowMs, 0);
      const expiresInSec = 60 - Math.floor((nowMs % 60000) / 1000);
      const origin = new URL(request.url).origin;
      const qrPayload = `${origin}/#/student/dashboard?batch=${encodeURIComponent(row.batch_name)}&pin=${pin}`;
      return jsonResponse({ ok: true, require_pin: true, batch_name: row.batch_name, pin, expires_in_sec: expiresInSec, qr_payload: qrPayload });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }

  // Offline GPS Queue Sync (Idempotent, Clock-Skew Guarded, Evaluated at Capture Timestamp)


  // =========================================================================
  // PHASE 5: FACULTY CONSOLIDATED ANONYMOUS FEEDBACK (Zero Student PII)
  // =========================================================================
  if (path === "/api/faculty/feedback" && request.method === "GET") {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "faculty" && auth.role !== "admin") {
      return jsonResponse({ ok: false, error: "Faculty access required" }, 401);
    }
    if (!isD1Enabled(env)) return jsonResponse({ ok: false, error: "Cloudflare D1 is required." }, 503);
    try {
      await ensureGeoTables(env);
      const isGeneric = !auth.email || auth.email === "faculty@quantumlearnings.in" || auth.role === "admin";
      const allBatches = await getBatchRowsHybrid(env, studentSheetId);
      const myBatchNames = new Set(
        allBatches
          .filter((b) => isGeneric || String(b.faculty_email || "").toLowerCase() === auth.email.toLowerCase())
          .map((b) => String(b.name || "").trim().toLowerCase())
      );

      const allRes = await env.DB.prepare(
        "SELECT week_key, batch_name, donor, faculty_email, q_concepts, q_explanation, q_practicals, q_doubts, q_theory_pct, q_interview_qns, q_on_time, suggestions, submitted_at FROM weekly_feedback ORDER BY id DESC"
      ).all();
      const rows = (allRes.results || []).filter(
        (r) =>
          isGeneric ||
          String(r.faculty_email || "").toLowerCase() === auth.email.toLowerCase() ||
          myBatchNames.has(String(r.batch_name || "").trim().toLowerCase())
      );

      const byBatchMap = new Map();
      for (const r of rows) {
        const k = String(r.batch_name || "").trim();
        if (!byBatchMap.has(k)) byBatchMap.set(k, { batch_name: k, donor: r.donor || "", rows: [] });
        byBatchMap.get(k).rows.push(r);
      }
      const byBatch = [...byBatchMap.values()].map((g) => ({
        batch_name: g.batch_name,
        donor: g.donor,
        ...summarizeFeedbackRows(g.rows),
      }));

      return jsonResponse({
        ok: true,
        current_week: getIstWeekKey(),
        overall: summarizeFeedbackRows(rows),
        by_batch: byBatch,
      });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }

  // =========================================================================
  // HIERARCHICAL CURRICULUM: Course -> Main Topic -> Subtopic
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

      const accessToken = env.GOOGLE_SERVICE_ACCOUNT_JSON ? await getGoogleAccessToken(env) : null;
      const subjectLabel = `${row.course_name} — ${row.main_topic}`;
      const { questions, source } = accessToken
        ? await pickMcqsForTopic(env, row.main_topic || row.course_name, row.subtopic_name, 15, accessToken)
        : { questions: [], source: "No Sheets Token" };
      if (!questions.length) {
        return jsonResponse({ ok: false, error: "Could not find matching MCQs in the Central Repository for this subtopic." }, 500);
      }

      const assessmentId = makeId("ASM");
      const now = istNowStr();
      const title = `${row.main_topic}: ${row.subtopic_name}`;
      await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO assessments (id, topic_id, subject, topic, donor, batch, faculty_email, faculty_name, title, questions_json, created_at, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Active')`
        ).bind(assessmentId, row.id, subjectLabel, row.subtopic_name, row.donor || "", row.batch_name, row.faculty_email || "", row.faculty_name || "", title, JSON.stringify(questions), now),
        env.DB.prepare("UPDATE curriculum_subtopics SET status='Covered', covered_at=?, assessment_id=? WHERE id=?")
          .bind(now, assessmentId, row.id),
      ]);

      return jsonResponse({
        ok: true,
        assessment_id: assessmentId,
        question_count: questions.length,
        source,
        message: `Marked "${row.subtopic_name}" Covered and generated ${questions.length} MCQs (${source})!`,
      });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }

  // CSR Daily Batch Classroom Photo Proof (list + upload)
  if (path === "/api/faculty/class-photos" && request.method === "GET") {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "faculty" && auth.role !== "admin") {
      return jsonResponse({ ok: false, error: "Faculty access required" }, 401);
    }
    const batch = String(url.searchParams.get("batch") || "").trim();
    const attDate = String(url.searchParams.get("date") || getIstParts().dateStr).trim();
    if (!batch || !isD1Enabled(env)) {
      return jsonResponse({ ok: true, batch, att_date: attDate, photos: [] });
    }
    try {
      await ensureGeoTables(env);
      const { results } = await env.DB.prepare(
        `SELECT * FROM batch_daily_photos
         WHERE LOWER(batch_name) = ? AND att_date = ?
         ORDER BY id DESC`
      ).bind(batch.toLowerCase(), attDate).all();
      return jsonResponse({
        ok: true,
        batch,
        att_date: attDate,
        photos: results || [],
        folder_url: (results && results[0] && results[0].folder_url) || "",
      });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }

  if (path === "/api/faculty/class-photos" && request.method === "POST") {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "faculty" && auth.role !== "admin") {
      return jsonResponse({ ok: false, error: "Faculty access required" }, 401);
    }
    let body = {};
    try { body = await request.json(); } catch { return jsonResponse({ ok: false, error: "Invalid JSON body" }, 400); }

    const batch = String(body.batch || "").trim();
    const donor = String(body.donor || "CSR").trim();
    const attDate = String(body.att_date || getIstParts().dateStr).trim();
    const sessionSlot = String(body.session_slot || "Full Day").trim().slice(0, 32);
    const note = String(body.note || "").trim().slice(0, 200);
    const mimeType = String(body.mimeType || "image/jpeg").trim();
    const base64 = String(body.base64 || "").trim();
    const presentCount = Math.max(0, Number(body.present_count) || 0);
    const totalCount = Math.max(0, Number(body.total_count) || 0);
    const lat = Number.isFinite(Number(body.lat)) && body.lat !== null && body.lat !== "" ? Number(body.lat) : null;
    const lng = Number.isFinite(Number(body.lng)) && body.lng !== null && body.lng !== "" ? Number(body.lng) : null;

    if (!batch) return jsonResponse({ ok: false, error: "Select a batch first." }, 400);
    if (!base64) return jsonResponse({ ok: false, error: "Missing photo image data." }, 400);
    if (!mimeType.startsWith("image/")) return jsonResponse({ ok: false, error: "Only image files are allowed." }, 400);
    if (base64.length > 4.5 * 1024 * 1024) return jsonResponse({ ok: false, error: "Compressed image is too large (max ~3 MB)." }, 400);
    if (lat === null || lng === null) {
      return jsonResponse(
        {
          ok: false,
          code: "GPS_REQUIRED",
          error: "GPS location is required for geotagged CSR classroom proof. Enable Location permission in your browser and try again.",
        },
        400
      );
    }

    try {
      await ensureGeoTables(env);
      let distM = null;
      let insideGeo = null;
      if (lat !== null && lng !== null && isD1Enabled(env)) {
        const gf = await env.DB.prepare("SELECT lat, lng, radius_m, geo_enabled FROM batch_geofences WHERE LOWER(batch_name) = ? LIMIT 1")
          .bind(batch.toLowerCase()).first();
        if (gf && gf.geo_enabled && Number.isFinite(Number(gf.lat)) && Number.isFinite(Number(gf.lng))) {
          distM = Math.round(haversineMeters(lat, lng, Number(gf.lat), Number(gf.lng)));
          insideGeo = distM <= (Number(gf.radius_m) || 150) ? 1 : 0;
        }
      }

      const facName = String(auth.name || auth.email || "Trainer").trim();
      const facEmail = String(auth.email || "faculty@quantumlearnings.in").trim().toLowerCase();
      const safeSlot = sessionSlot.replace(/[^a-zA-Z0-9]+/g, "_");
      const safeFac = facName.replace(/[^a-zA-Z0-9]+/g, "_").slice(0, 24);
      const stamp = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(11, 16).replace(":", "");
      const ext = mimeType.includes("png") ? "png" : "jpg";
      const fileName = `${attDate}_${safeSlot}_${safeFac}_${stamp}.${ext}`;

      const webappUrl = (env.NEW_DRIVE_WEBAPP_URL || DEFAULT_WEBAPP_URL).trim();
      const upRes = await fetch(webappUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "upload_proof",
          folderId: (env.CLASS_PROOF_FOLDER_ID || env.PROOF_FOLDER_ID || DEFAULT_PROOF_FOLDER_ID).trim(),
          company: `CSR_ClassProof_${donor}`,
          title: batch,
          fileName,
          mimeType,
          base64,
        }),
      });
      const upData = await upRes.json();
      if (!upData.ok || !upData.file_url) {
        return jsonResponse({ ok: false, error: upData.error || "Drive upload failed." }, 500);
      }

      const now = istNowStr();
      const insertRes = await env.DB.prepare(
        `INSERT INTO batch_daily_photos
         (att_date, batch_name, donor, faculty_email, faculty_name, session_slot, note, file_id, file_url, folder_url, lat, lng, dist_m, inside_geofence, present_count, total_count, uploaded_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        attDate, batch, donor, facEmail, facName, sessionSlot, note,
        upData.file_id || "", upData.file_url, upData.folder_url || "",
        lat, lng, distM, insideGeo, presentCount, totalCount, now
      ).run();

      return jsonResponse({
        ok: true,
        id: insertRes?.meta?.last_row_id || null,
        file_url: upData.file_url,
        folder_url: upData.folder_url || "",
        dist_m: distM,
        inside_geofence: insideGeo,
        uploaded_at: now,
        message: "Daily batch photo uploaded and logged for CSR audit!",
      });
    } catch (err) {
      return jsonResponse({ ok: false, error: "Class photo upload failed: " + err.message }, 500);
    }
  }

  return null;
}
