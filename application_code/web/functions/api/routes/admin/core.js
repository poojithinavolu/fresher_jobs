import {
  SHEET_TABS,
  DEFAULT_ACTIVE_DAYS,
  getIstParts,
  getIstWeekKey,
  summarizeFeedbackRows,
  parseHhMm,
  computeGeoWindow,
  normalizeGeoConfigRow,
  generateRandomSecretHex,
  isAllowedGoogleMapsHost,
  extractCoordsFromMapsText,
  istNowStr,
  makeId,
  jsonResponse,
  sha256Hex,
  normalizePhone,
} from "../../lib/config.js";
import { resolveAuth } from "../../lib/auth.js";
import {
  getGoogleAccessToken,
  sheetsGetValues,
  sheetsAppendRow,
  sheetsAppendRows,
  ensureSheetTab,
  sheetsUpsertRow,
  sendBrevoEmail,
} from "../../lib/sheets.js";
import {
  isD1Enabled,
  bgMirror,
  ensureGeoTables,
  getGeoConfigMapFromD1,
  getBatchRowsHybrid,
  syncSheetsToD1,
} from "../../lib/db.js";


export async function handleAdminCore(context, url, path, cfg) {
  const { request, env } = context;
  const { owner, repo, workflow, studentSheetId } = cfg;

  if (path === "/api/admin/overview" && request.method === "GET") {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "admin") return jsonResponse({ ok: false, error: "Admin access required" }, 401);
    try {
      if (isD1Enabled(env)) {
        await ensureGeoTables(env);
        const [stuCnt, batCnt, facCnt, topRes, currRes, asmCnt] = await Promise.all([
          env.DB.prepare("SELECT COUNT(*) as c FROM students WHERE email IS NOT NULL AND TRIM(email) != ''").first(),
          env.DB.prepare("SELECT COUNT(*) as c FROM batches WHERE name IS NOT NULL AND TRIM(name) != ''").first(),
          env.DB.prepare("SELECT COUNT(*) as c FROM faculty WHERE email IS NOT NULL AND TRIM(email) != ''").first(),
          env.DB.prepare("SELECT COUNT(*) as total, SUM(CASE WHEN LOWER(status) = 'covered' THEN 1 ELSE 0 END) as covered FROM topics").first(),
          env.DB.prepare("SELECT COUNT(*) as total, SUM(CASE WHEN LOWER(status) = 'covered' THEN 1 ELSE 0 END) as covered FROM curriculum_subtopics").first().catch(() => ({ total: 0, covered: 0 })),
          env.DB.prepare("SELECT COUNT(*) as c FROM assessments").first(),
        ]);
        if ((batCnt?.c || 0) > 0 || (facCnt?.c || 0) > 0 || (stuCnt?.c || 0) > 0) {
          return jsonResponse({
            ok: true,
            stats: {
              students: Number(stuCnt?.c || 0),
              batches: Number(batCnt?.c || 0),
              faculty: Number(facCnt?.c || 0),
              topics: Number(topRes?.total || 0) + Number(currRes?.total || 0),
              topics_covered: Number(topRes?.covered || 0) + Number(currRes?.covered || 0),
              assessments: Number(asmCnt?.c || 0),
            },
          });
        }
      }
      const accessToken = await getGoogleAccessToken(env);
      await Promise.all([
        ensureSheetTab(studentSheetId, SHEET_TABS.batches, accessToken),
        ensureSheetTab(studentSheetId, SHEET_TABS.faculty, accessToken),
        ensureSheetTab(studentSheetId, SHEET_TABS.topics, accessToken),
        ensureSheetTab(studentSheetId, SHEET_TABS.assessments, accessToken),
      ]);
      const [stuRows, batchRows, facRows, topicRows, assessRows] = await Promise.all([
        sheetsGetValues(studentSheetId, "Sheet1!A2:N", accessToken),
        sheetsGetValues(studentSheetId, "Batches!A2:H", accessToken),
        sheetsGetValues(studentSheetId, "Faculty!A2:I", accessToken),
        sheetsGetValues(studentSheetId, "Topics!A2:K", accessToken),
        sheetsGetValues(studentSheetId, "Assessments!A2:L", accessToken),
      ]);
      return jsonResponse({
        ok: true,
        stats: {
          students: stuRows.filter((r) => r[2]).length,
          batches: batchRows.filter((r) => r[1]).length,
          faculty: facRows.filter((r) => r[2]).length,
          topics: topicRows.filter((r) => r[2]).length,
          topics_covered: topicRows.filter((r) => String(r[7] || "").toLowerCase() === "covered").length,
          assessments: assessRows.filter((r) => r[0]).length,
        },
      });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }

  if (path === "/api/admin/faculty" && (request.method === "GET" || request.method === "POST")) {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "admin") return jsonResponse({ ok: false, error: "Admin access required" }, 401);
    try {
      if (request.method === "GET") {
        if (isD1Enabled(env)) {
          await ensureGeoTables(env);
          const [facRes, batRes, stuRes] = await Promise.all([
            env.DB.prepare("SELECT id, name, email, phone, subjects, donors, status, created_at FROM faculty ORDER BY name ASC").all(),
            env.DB.prepare("SELECT name, faculty_email FROM batches WHERE name IS NOT NULL AND TRIM(name) != ''").all(),
            env.DB.prepare("SELECT email, batch FROM students WHERE email IS NOT NULL AND TRIM(email) != ''").all(),
          ]);
          const fRows = facRes.results || [];
          if (fRows.length > 0) {
            const bRows = batRes.results || [];
            const sRows = stuRes.results || [];
            const faculty = fRows
              .filter((r) => r.email)
              .map((r) => {
                const fEmail = String(r.email || "").trim().toLowerCase();
                const fBatches = bRows.filter((b) => String(b.faculty_email || "").trim().toLowerCase() === fEmail);
                const fBatchSet = new Set(fBatches.map((b) => String(b.name || "").trim().toLowerCase()));
                const fStudents = sRows.filter((s) => fBatchSet.has(String(s.batch || "").trim().toLowerCase())).length;
                return {
                  id: r.id || "",
                  name: r.name || "",
                  email: r.email || "",
                  phone: r.phone || "",
                  subjects: r.subjects || "",
                  donors: r.donors || "",
                  status: r.status || "Active",
                  created_at: r.created_at || "",
                  batch_count: fBatches.length,
                  student_count: fStudents,
                };
              });
            return jsonResponse({ ok: true, faculty });
          }
        }
        const accessToken = await getGoogleAccessToken(env);
        await ensureSheetTab(studentSheetId, SHEET_TABS.faculty, accessToken);
        const [rows, batchRows, stuRows] = await Promise.all([
          sheetsGetValues(studentSheetId, "Faculty!A2:I", accessToken),
          sheetsGetValues(studentSheetId, "Batches!A2:H", accessToken),
          sheetsGetValues(studentSheetId, "Sheet1!A2:N", accessToken),
        ]);
        const faculty = rows
          .filter((r) => r[2])
          .map((r) => {
            const fEmail = String(r[2] || "").trim().toLowerCase();
            const fBatches = batchRows.filter((b) => b[1] && String(b[3] || "").trim().toLowerCase() === fEmail);
            const fBatchSet = new Set(fBatches.map((b) => String(b[1] || "").trim().toLowerCase()));
            const fStudents = stuRows.filter((s) => s[2] && fBatchSet.has(String(s[13] || "").trim().toLowerCase())).length;
            return {
              id: r[0] || "",
              name: r[1] || "",
              email: r[2] || "",
              phone: r[4] || "",
              subjects: r[5] || "",
              donors: r[6] || "",
              status: r[7] || "Active",
              created_at: r[8] || "",
              batch_count: fBatches.length,
              student_count: fStudents,
            };
          });
        return jsonResponse({ ok: true, faculty });
      }
      const accessToken = await getGoogleAccessToken(env);
      await ensureSheetTab(studentSheetId, SHEET_TABS.faculty, accessToken);
      const body = await request.json();
      const name = String(body.name || "").trim();
      const email = String(body.email || "").trim().toLowerCase();
      const password = String(body.password || "").trim();
      if (!name || !email || !password) {
        return jsonResponse({ ok: false, error: "Name, email, and password are required." }, 400);
      }
      const existing = await sheetsGetValues(studentSheetId, "Faculty!C2:C", accessToken);
      if (existing.some((r) => String(r[0] || "").trim().toLowerCase() === email)) {
        return jsonResponse({ ok: false, error: "A faculty member with this email already exists." }, 409);
      }
      const pwHash = await sha256Hex(`${email}:${password}`);
      const id = makeId("FAC");
      const createdAt = istNowStr();
      await sheetsAppendRow(
        studentSheetId,
        "Faculty!A:I",
        [
          id,
          name,
          email,
          pwHash,
          String(body.phone || "").trim(),
          String(body.subjects || "").trim(),
          String(body.donors || "").trim(),
          "Active",
          createdAt,
        ],
        accessToken
      );
      if (isD1Enabled(env)) {
        await env.DB.prepare(
          `INSERT OR REPLACE INTO faculty (email, id, name, password_hash, phone, subjects, donors, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'Active', ?)`
        ).bind(email, id, name, pwHash, String(body.phone || "").trim(), String(body.subjects || "").trim(), String(body.donors || "").trim(), createdAt).run();
      }
      return jsonResponse({ ok: true, id, message: `Faculty ${name} added.` });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }

  if (path === "/api/admin/batches" && (request.method === "GET" || request.method === "POST")) {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "admin") return jsonResponse({ ok: false, error: "Admin access required" }, 401);
    try {
      if (request.method === "GET") {
        if (isD1Enabled(env)) {
          await ensureGeoTables(env);
          const [batRes, stuCntRes, geoMap] = await Promise.all([
            env.DB.prepare("SELECT * FROM batches ORDER BY created_at DESC").all(),
            env.DB.prepare("SELECT LOWER(TRIM(batch)) as b, COUNT(*) as cnt FROM students WHERE batch IS NOT NULL AND TRIM(batch) != '' GROUP BY LOWER(TRIM(batch))").all(),
            getGeoConfigMapFromD1(env),
          ]);
          const batRows = batRes.results || [];
          if (batRows.length > 0) {
            const countByBatch = {};
            for (const c of stuCntRes.results || []) countByBatch[c.b] = Number(c.cnt || 0);
            const batches = batRows.map((r) => {
              const bName = r.name || "";
              const geo = normalizeGeoConfigRow(geoMap.get(bName.trim().toLowerCase()), { id: r.id || "", name: bName, donor: r.donor || "" });
              return {
                id: r.id || "",
                name: bName,
                donor: r.donor || "",
                faculty_email: r.faculty_email || "",
                faculty_name: r.faculty_name || "",
                start_date: r.start_date || "",
                status: r.status || "Active",
                created_at: r.created_at || "",
                student_count: countByBatch[bName.trim().toLowerCase()] || 0,
                geofence: geo,
              };
            });
            return jsonResponse({ ok: true, batches });
          }
        }
        const accessToken = await getGoogleAccessToken(env);
        await ensureSheetTab(studentSheetId, SHEET_TABS.batches, accessToken);
        const [rows, stuRows] = await Promise.all([
          sheetsGetValues(studentSheetId, "Batches!A2:H", accessToken),
          sheetsGetValues(studentSheetId, "Sheet1!A2:N", accessToken),
        ]);
        const countByBatch = {};
        for (const s of stuRows) {
          const b = String(s[13] || "").trim().toLowerCase();
          if (s[2] && b) countByBatch[b] = (countByBatch[b] || 0) + 1;
        }
        const geoMap = isD1Enabled(env) ? await getGeoConfigMapFromD1(env) : new Map();
        const batches = rows
          .filter((r) => r[1])
          .map((r) => {
            const bName = r[1] || "";
            const geo = normalizeGeoConfigRow(geoMap.get(bName.trim().toLowerCase()), { id: r[0] || "", name: bName, donor: r[2] || "" });
            return {
              id: r[0] || "",
              name: bName,
              donor: r[2] || "",
              faculty_email: r[3] || "",
              faculty_name: r[4] || "",
              start_date: r[5] || "",
              status: r[6] || "Active",
              created_at: r[7] || "",
              student_count: countByBatch[bName.trim().toLowerCase()] || 0,
              geofence: geo,
            };
          });
        return jsonResponse({ ok: true, batches });
      }
      const accessToken = await getGoogleAccessToken(env);
      await ensureSheetTab(studentSheetId, SHEET_TABS.batches, accessToken);
      const body = await request.json();
      const name = String(body.name || "").trim();
      const donor = String(body.donor || "").trim();
      const facultyEmail = String(body.faculty_email || "").trim().toLowerCase();
      const facultyName = String(body.faculty_name || "").trim();
      if (!name || !donor) {
        return jsonResponse({ ok: false, error: "Batch name and Donor are required." }, 400);
      }
      if (isD1Enabled(env)) {
        const dupBat = await env.DB.prepare("SELECT name FROM batches WHERE LOWER(TRIM(name)) = ? LIMIT 1")
          .bind(name.toLowerCase()).first().catch(() => null);
        if (dupBat) {
          return jsonResponse({ ok: false, error: `Batch "${dupBat.name}" already exists. Choose a different batch name.` }, 409);
        }
      }
      const id = makeId("BAT");
      const startDate = String(body.start_date || "").trim();
      const createdAt = istNowStr();
      await sheetsAppendRow(
        studentSheetId,
        "Batches!A:H",
        [id, name, donor, facultyEmail, facultyName, startDate, "Active", createdAt],
        accessToken
      );
      if (isD1Enabled(env)) {
        await env.DB.prepare(
          `INSERT OR REPLACE INTO batches (id, name, donor, faculty_email, faculty_name, start_date, status, created_at)
           VALUES (?, ?, ?, ?, ?, ?, 'Active', ?)`
        ).bind(id, name, donor, facultyEmail, facultyName, startDate, createdAt).run();
      }
      return jsonResponse({ ok: true, id, message: `Batch "${name}" created under ${donor}.` });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }

  if (path === "/api/admin/students" && (request.method === "GET" || request.method === "POST")) {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "admin") return jsonResponse({ ok: false, error: "Admin access required" }, 401);
    try {
      if (request.method === "GET") {
        if (isD1Enabled(env)) {
          await ensureGeoTables(env);
          const sRes = await env.DB.prepare("SELECT registered_at, name, email, phone, donor, college, skills, stream, graduation_year, experience_type, location, trainer, batch FROM students WHERE email IS NOT NULL AND TRIM(email) != '' ORDER BY name ASC").all();
          const sRows = sRes.results || [];
          if (sRows.length > 0) {
            return jsonResponse({
              ok: true,
              students: sRows.map((r) => ({
                registered_at: r.registered_at || "",
                name: r.name || "",
                email: r.email || "",
                phone: r.phone || "",
                donor: r.donor || "",
                college: r.college || "",
                skills: r.skills || "",
                stream: r.stream || "",
                grad_year: r.graduation_year || "",
                exp_type: r.experience_type || "",
                location: r.location || "",
                trainer: r.trainer || "",
                batch: r.batch || "",
              })),
            });
          }
        }
        const accessToken = await getGoogleAccessToken(env);
        const rows = await sheetsGetValues(studentSheetId, "Sheet1!A2:N", accessToken);
        const students = rows
          .filter((r) => r[2])
          .map((r) => ({
            registered_at: r[0] || "",
            name: r[1] || "",
            email: r[2] || "",
            phone: r[3] || "",
            donor: r[5] || "",
            college: r[6] || "",
            skills: r[7] || "",
            stream: r[8] || "",
            grad_year: r[9] || "",
            exp_type: r[10] || "",
            location: r[11] || "",
            trainer: r[12] || "",
            batch: r[13] || "",
          }));
        return jsonResponse({ ok: true, students });
      }

      const accessToken = await getGoogleAccessToken(env);
      const body = await request.json();
      const items = Array.isArray(body.students) ? body.students : [body];
      const defaultBatch = String(body.batch || "").trim();
      const defaultDonor = String(body.donor || "").trim();
      const defaultTrainer = String(body.trainer || "").trim();
      const defaultPassword = String(body.default_password || "Quantum@123").trim();

      const existingRows = await sheetsGetValues(studentSheetId, "Sheet1!C2:D", accessToken);
      const existingEmails = new Set(existingRows.map((r) => String(r[0] || "").trim().toLowerCase()).filter(Boolean));

      const toAppend = [];
      let skipped = 0;
      const now = istNowStr();
      for (const s of items) {
        const name = String(s.name || "").trim();
        const email = String(s.email || "").trim().toLowerCase();
        if (!name || !email || !email.includes("@")) {
          skipped++;
          continue;
        }
        if (existingEmails.has(email)) {
          skipped++;
          continue;
        }
        existingEmails.add(email);
        const pw = String(s.password || defaultPassword).trim();
        const pwHash = await sha256Hex(`${email}:${pw}`);
        toAppend.push([
          now,
          name,
          email,
          normalizePhone(s.phone || ""),
          pwHash,
          String(s.donor || defaultDonor).trim(),
          String(s.college || "").trim(),
          String(s.skills || "").trim(),
          String(s.stream || "").trim(),
          String(s.graduation_year || "2025").trim(),
          String(s.experience_type || "Fresher").trim(),
          String(s.location || "").trim(),
          String(s.trainer || defaultTrainer).trim(),
          String(s.batch || defaultBatch).trim(),
        ]);
      }

      if (toAppend.length > 0) {
        await sheetsAppendRows(studentSheetId, "Sheet1!A:N", toAppend, accessToken);
        if (isD1Enabled(env)) {
          const stmts = toAppend.map((r) =>
            env.DB.prepare(
              `INSERT OR REPLACE INTO students (email, registered_at, name, phone, password_hash, donor, college, skills, stream, graduation_year, experience_type, location, trainer, batch)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            ).bind(r[2], r[0], r[1], r[3], r[4], r[5], r[6], r[7], r[8], r[9], r[10], r[11], r[12], r[13])
          );
          for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
        }
      }
      return jsonResponse({
        ok: true,
        added: toAppend.length,
        skipped,
        message: `Added ${toAppend.length} student(s)${skipped ? ` (${skipped} skipped/duplicate)` : ""}.`,
      });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }

  if (path === "/api/admin/topics" && (request.method === "GET" || request.method === "POST")) {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "admin") return jsonResponse({ ok: false, error: "Admin access required" }, 401);
    try {
      if (request.method === "GET") {
        if (isD1Enabled(env)) {
          await ensureGeoTables(env);
          const [topRes, currRes] = await Promise.all([
            env.DB.prepare("SELECT id, subject, topic, donor, batch, faculty_email, faculty_name, status, covered_at, assessment_id, created_at FROM topics").all(),
            env.DB.prepare("SELECT id, course_name, main_topic, subtopic_name, donor, batch_name, faculty_email, faculty_name, status, covered_at, assessment_id, created_at FROM curriculum_subtopics ORDER BY course_name, batch_name, main_topic, subtopic_name").all().catch(() => ({ results: [] })),
          ]);
          const legacyTopics = (topRes.results || []).map((r) => ({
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
            created_at: r.created_at || "",
            source: "manual",
          }));
          const currTopics = (currRes.results || []).map((r) => ({
            id: r.id || "",
            subject: r.main_topic ? `${r.course_name || "Course"} — ${r.main_topic}` : (r.course_name || "Course"),
            topic: r.subtopic_name || "",
            donor: r.donor || "",
            batch: r.batch_name || "",
            faculty_email: r.faculty_email || "",
            faculty_name: r.faculty_name || "",
            status: r.status || "Pending",
            covered_at: r.covered_at || "",
            assessment_id: r.assessment_id || "",
            created_at: r.created_at || "",
            source: "curriculum",
          }));
          if (legacyTopics.length > 0 || currTopics.length > 0) {
            return jsonResponse({ ok: true, topics: [...currTopics, ...legacyTopics] });
          }
        }
        const accessToken = await getGoogleAccessToken(env);
        await ensureSheetTab(studentSheetId, SHEET_TABS.topics, accessToken);
        const rows = await sheetsGetValues(studentSheetId, "Topics!A2:K", accessToken);
        const topics = rows
          .filter((r) => r[2])
          .map((r) => ({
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
            created_at: r[10] || "",
          }));
        return jsonResponse({ ok: true, topics });
      }
      const accessToken = await getGoogleAccessToken(env);
      await ensureSheetTab(studentSheetId, SHEET_TABS.topics, accessToken);
      const body = await request.json();
      const subject = String(body.subject || "").trim();
      const donor = String(body.donor || "").trim();
      const batch = String(body.batch || "").trim();
      const facultyEmail = String(body.faculty_email || "").trim().toLowerCase();
      const facultyName = String(body.faculty_name || "").trim();
      const topicList = Array.isArray(body.topics)
        ? body.topics
        : String(body.topic || "")
            .split(/\r?\n|,/)
            .map((s) => s.trim())
            .filter(Boolean);
      if (!subject || !topicList.length || !donor) {
        return jsonResponse({ ok: false, error: "Subject, Donor, and at least one Topic are required." }, 400);
      }
      const now = istNowStr();
      const rowsToAdd = topicList.map((t) => [
        makeId("TOP"),
        subject,
        t,
        donor,
        batch,
        facultyEmail,
        facultyName,
        "Pending",
        "",
        "",
        now,
      ]);
      await sheetsAppendRows(studentSheetId, "Topics!A:K", rowsToAdd, accessToken);
      if (isD1Enabled(env)) {
        const stmts = rowsToAdd.map((r) =>
          env.DB.prepare(
            `INSERT OR REPLACE INTO topics (id, subject, topic, donor, batch, faculty_email, faculty_name, status, covered_at, assessment_id, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).bind(r[0], r[1], r[2], r[3], r[4], r[5], r[6], r[7], r[8], r[9], r[10])
        );
        for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
      }
      return jsonResponse({ ok: true, added: rowsToAdd.length, message: `Uploaded ${rowsToAdd.length} topic(s) under ${subject}.` });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }

  // =========================================================================
  // FACULTY / TRAINER ENDPOINTS (Attendance, Topics, Auto-Assessment, Marks)
  // =========================================================================

  if (path === "/api/admin/sync-d1" && request.method === "POST") {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "admin") return jsonResponse({ ok: false, error: "Admin access required" }, 401);
    try {
      const res = await syncSheetsToD1(env, studentSheetId);
      return jsonResponse({ ok: true, ...res });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }



  return null;
}
