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
} from "../lib/config.js";
import { resolveAuth } from "../lib/auth.js";
import {
  getGoogleAccessToken,
  sheetsGetValues,
  sheetsAppendRow,
  sheetsAppendRows,
  ensureSheetTab,
  sheetsUpsertRow,
  sendBrevoEmail,
} from "../lib/sheets.js";
import {
  isD1Enabled,
  bgMirror,
  ensureGeoTables,
  getGeoConfigMapFromD1,
  getBatchRowsHybrid,
  syncSheetsToD1,
} from "../lib/db.js";

export async function handleAdminRoutes(context, url, path, cfg) {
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


  if (path === "/api/admin/batch-geofences" && request.method === "GET") {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "admin") return jsonResponse({ ok: false, error: "Admin access required" }, 401);
    if (!isD1Enabled(env)) return jsonResponse({ ok: false, error: "Cloudflare D1 is required for geofence attendance." }, 503);
    try {
      await ensureGeoTables(env);
      const ist = getIstParts();
      const [batches, geoRes, todayRes] = await Promise.all([
        getBatchRowsHybrid(env, studentSheetId),
        env.DB.prepare("SELECT * FROM batch_geofences").all(),
        env.DB.prepare("SELECT batch_name, role, status, COUNT(*) as cnt FROM geo_attendance WHERE att_date = ? GROUP BY batch_name, role, status")
          .bind(ist.dateStr).all(),
      ]);
      const geoMap = new Map((geoRes.results || []).map((g) => [String(g.batch_name || "").toLowerCase(), g]));
      const counts = {};
      for (const row of todayRes.results || []) {
        const k = String(row.batch_name || "").toLowerCase();
        if (!counts[k]) counts[k] = { stu_present: 0, stu_half: 0, fac_status: "Absent" };
        if (row.role === "faculty") {
          counts[k].fac_status = row.status;
        } else {
          if (row.status === "Present") counts[k].stu_present += Number(row.cnt || 0);
          if (row.status === "Half Day") counts[k].stu_half += Number(row.cnt || 0);
        }
      }
      const list = batches.map((b) => {
        const raw = geoMap.get(b.name.trim().toLowerCase());
        const geo = normalizeGeoConfigRow(raw, b);
        const win = computeGeoWindow(geo, ist);
        return {
          ...b,
          geofence: geo,
          window: win,
          today: counts[b.name.trim().toLowerCase()] || { stu_present: 0, stu_half: 0, fac_status: "Absent" },
        };
      });
      return jsonResponse({ ok: true, server_ist: ist.fullStr, date: ist.dateStr, batches: list });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }

  if (path === "/api/admin/batch-geofence" && request.method === "POST") {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "admin") return jsonResponse({ ok: false, error: "Admin access required" }, 401);
    if (!isD1Enabled(env)) return jsonResponse({ ok: false, error: "Cloudflare D1 is required for geofence attendance." }, 503);
    try {
      await ensureGeoTables(env);
      const body = await request.json();
      const batchName = String(body.batch_name || "").trim();
      if (!batchName) return jsonResponse({ ok: false, error: "batch_name is required." }, 400);

      const geoEnabled = body.geo_enabled ? 1 : 0;
      const lat = body.lat !== "" && body.lat !== null && body.lat !== undefined ? Number(body.lat) : null;
      const lng = body.lng !== "" && body.lng !== null && body.lng !== undefined ? Number(body.lng) : null;
      if (geoEnabled === 1 && (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180)) {
        return jsonResponse({ ok: false, error: "Valid Latitude (-90..90) and Longitude (-180..180) are required when enabling GPS attendance." }, 400);
      }

      const radiusM = Math.max(30, Math.min(2000, Math.round(Number(body.radius_m) || 150)));
      const windowMin = Math.max(10, Math.min(180, Math.round(Number(body.window_min) || 60)));
      const startTime = String(body.class_start_time || "10:00").trim();
      const endTime = String(body.class_end_time || "17:00").trim();
      if (parseHhMm(endTime, -1) <= parseHhMm(startTime, 9999)) {
        return jsonResponse({ ok: false, error: "Class End Time must be later than Class Start Time." }, 400);
      }
      const activeDays = Array.isArray(body.active_days)
        ? body.active_days.map((d) => String(d).trim().slice(0, 3)).filter(Boolean).join(",")
        : String(body.active_days || DEFAULT_ACTIVE_DAYS).trim() || DEFAULT_ACTIVE_DAYS;
      const locationLabel = String(body.location_label || "").trim();
      const sheetUrl = String(body.sheet_url || "").trim();
      const donor = String(body.donor || "").trim();
      const batchId = String(body.batch_id || "").trim();
      const requirePin = body.require_pin ? 1 : 0;
      const updatedAt = getIstParts().fullStr;

      const curCfg = await env.DB.prepare("SELECT pin_secret FROM batch_geofences WHERE LOWER(batch_name) = ? LIMIT 1")
        .bind(batchName.toLowerCase()).first();
      const pinSecret = curCfg?.pin_secret || (requirePin === 1 ? generateRandomSecretHex(16) : "");

      await env.DB.prepare(
        `INSERT INTO batch_geofences
         (batch_name, batch_id, donor, geo_enabled, location_label, lat, lng, radius_m, class_start_time, class_end_time, window_min, active_days, sheet_url, require_pin, pin_secret, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(batch_name) DO UPDATE SET
           batch_id = COALESCE(NULLIF(excluded.batch_id, ''), batch_geofences.batch_id),
           donor = COALESCE(NULLIF(excluded.donor, ''), batch_geofences.donor),
           geo_enabled = excluded.geo_enabled,
           location_label = excluded.location_label,
           lat = excluded.lat,
           lng = excluded.lng,
           radius_m = excluded.radius_m,
           class_start_time = excluded.class_start_time,
           class_end_time = excluded.class_end_time,
           window_min = excluded.window_min,
           active_days = excluded.active_days,
           sheet_url = excluded.sheet_url,
           require_pin = excluded.require_pin,
           pin_secret = COALESCE(NULLIF(batch_geofences.pin_secret, ''), excluded.pin_secret),
           updated_at = excluded.updated_at`
      ).bind(
        batchName, batchId, donor, geoEnabled, locationLabel,
        Number.isFinite(lat) ? lat : null, Number.isFinite(lng) ? lng : null,
        radiusM, startTime, endTime, windowMin, activeDays, sheetUrl, requirePin, pinSecret, updatedAt
      ).run();

      if (env.GOOGLE_SERVICE_ACCOUNT_JSON) {
        bgMirror(
          context,
          (async () => {
            const accessToken = await getGoogleAccessToken(env);
            await sheetsUpsertRow(
              studentSheetId,
              SHEET_TABS.batchGeofences,
              [0],
              [batchName],
              [batchName, donor, geoEnabled ? "YES" : "NO", locationLabel, lat ?? "", lng ?? "", radiusM, startTime, endTime, windowMin, activeDays, sheetUrl, updatedAt],
              accessToken
            );
          })()
        );
      }

      const saved = {
        batch_name: batchName, donor, geo_enabled: geoEnabled === 1, location_label: locationLabel,
        lat, lng, radius_m: radiusM, class_start_time: startTime, class_end_time: endTime,
        window_min: windowMin, active_days: activeDays, sheet_url: sheetUrl, require_pin: requirePin === 1, updated_at: updatedAt,
      };
      return jsonResponse({ ok: true, geofence: saved, window: computeGeoWindow(saved), message: `Geofence saved for "${batchName}".` });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }

  if (path === "/api/admin/geo-attendance" && request.method === "GET") {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "admin") return jsonResponse({ ok: false, error: "Admin access required" }, 401);
    if (!isD1Enabled(env)) return jsonResponse({ ok: false, error: "Cloudflare D1 is required." }, 503);
    try {
      await ensureGeoTables(env);
      const batch = String(url.searchParams.get("batch") || "").trim();
      const date = String(url.searchParams.get("date") || getIstParts().dateStr).trim();
      if (!batch) return jsonResponse({ ok: false, error: "batch query parameter required" }, 400);

      const [geoCfg, geoRows, stuRes, devRes, blockedRes] = await Promise.all([
        env.DB.prepare("SELECT * FROM batch_geofences WHERE LOWER(batch_name) = ? LIMIT 1").bind(batch.toLowerCase()).first(),
        env.DB.prepare("SELECT * FROM geo_attendance WHERE att_date = ? AND LOWER(batch_name) = ? ORDER BY role ASC, user_name ASC")
          .bind(date, batch.toLowerCase()).all(),
        env.DB.prepare("SELECT name, email, donor FROM students WHERE LOWER(batch) = ? ORDER BY name ASC")
          .bind(batch.toLowerCase()).all(),
        env.DB.prepare("SELECT user_email, device_label, bound_at FROM student_devices").all(),
        env.DB.prepare(
          `SELECT user_email, slot, event_type, reason, device_label, created_at FROM geo_device_logs
           WHERE att_date = ? AND LOWER(batch_name) = ? AND event_type LIKE 'BLOCKED_%'
           ORDER BY id DESC LIMIT 30`
        ).bind(date, batch.toLowerCase()).all(),
      ]);
      const rows = geoRows.results || [];
      const devMap = new Map((devRes.results || []).map((d) => [String(d.user_email || "").toLowerCase(), d]));
      const faculty = rows.filter((r) => r.role === "faculty");
      const stuGeoMap = new Map(rows.filter((r) => r.role !== "faculty").map((r) => [String(r.user_email || "").toLowerCase(), r]));
      const students = (stuRes.results || []).map((s) => {
        const em = String(s.email || "").toLowerCase();
        const g = stuGeoMap.get(em);
        const dev = devMap.get(em);
        const base = g || { user_email: s.email, user_name: s.name, donor: s.donor, role: "student", check_in_at: "", check_out_at: "", status: "Absent", source: "—" };
        return { ...base, device_bound: Boolean(dev), device_label: dev?.device_label || "", bound_at: dev?.bound_at || "" };
      });
      // Include any student row in geo_attendance not in students table yet
      for (const r of rows) {
        const em = String(r.user_email || "").toLowerCase();
        if (r.role !== "faculty" && !students.some((x) => String(x.user_email).toLowerCase() === em)) {
          const dev = devMap.get(em);
          students.push({ ...r, device_bound: Boolean(dev), device_label: dev?.device_label || "", bound_at: dev?.bound_at || "" });
        }
      }
      return jsonResponse({
        ok: true,
        date,
        batch,
        geofence: geoCfg ? normalizeGeoConfigRow(geoCfg) : null,
        faculty,
        students,
        blocked_attempts: blockedRes.results || [],
      });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }

  // Admin or Faculty: Reset a student's bound device (for new phone / browser reset)
  if (path === "/api/admin/reset-device" && request.method === "POST") {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "admin" && auth.role !== "faculty") {
      return jsonResponse({ ok: false, error: "Admin or Faculty access required." }, 401);
    }
    if (!isD1Enabled(env)) {
      return jsonResponse({ ok: false, error: "Cloudflare D1 is required." }, 503);
    }
    try {
      await ensureGeoTables(env);
      const body = await request.json();
      const targetEmail = String(body.email || body.user_email || "").trim().toLowerCase();
      if (!targetEmail) return jsonResponse({ ok: false, error: "Student email is required." }, 400);
      const ist = getIstParts();
      const cur = await env.DB.prepare("SELECT bound_device_id, device_label FROM student_devices WHERE LOWER(user_email) = ? LIMIT 1")
        .bind(targetEmail).first();
      await env.DB.prepare("DELETE FROM student_devices WHERE LOWER(user_email) = ?").bind(targetEmail).run();
      await env.DB.prepare(
        `INSERT INTO geo_device_logs (att_date, batch_name, slot, device_id, user_email, event_type, reason, device_label, created_at)
         VALUES (?, ?, 'reset', ?, ?, 'DEVICE_RESET', ?, ?, ?)`
      ).bind(
        ist.dateStr,
        String(body.batch_name || "").trim(),
        cur?.bound_device_id || "none",
        targetEmail,
        `Reset by ${auth.role} (${auth.email || auth.role})`,
        cur?.device_label || "",
        ist.fullStr
      ).run();
      return jsonResponse({ ok: true, message: `Device binding reset for ${targetEmail}. Their next check-in will bind their new phone.` });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }


  if (path === "/api/admin/resolve-maps-url" && request.method === "POST") {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "admin") return jsonResponse({ ok: false, error: "Admin access required" }, 401);
    try {
      const body = await request.json();
      let currentUrl = String(body.url || "").trim();
      if (!currentUrl) return jsonResponse({ ok: false, error: "Please provide a Google Maps URL." }, 400);

      // Direct regex check before making any outbound call
      const direct = extractCoordsFromMapsText(currentUrl);
      if (direct) return jsonResponse({ ok: true, ...direct, resolved_url: currentUrl });

      let parsed;
      try { parsed = new URL(currentUrl); } catch { return jsonResponse({ ok: false, error: "Invalid URL format." }, 400); }
      if (!["http:", "https:"].includes(parsed.protocol) || !isAllowedGoogleMapsHost(parsed.hostname)) {
        return jsonResponse({ ok: false, error: "Only Google Maps links (maps.app.goo.gl, goo.gl, maps.google.com, google.com/maps) are supported." }, 400);
      }

      for (let hop = 0; hop < 6; hop++) {
        const res = await fetch(currentUrl, {
          method: "GET",
          redirect: "manual",
          headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0" },
        });
        const loc = res.headers.get("location");
        if (loc) {
          const nextUrl = new URL(loc, currentUrl).toString();
          const hit = extractCoordsFromMapsText(nextUrl);
          if (hit) return jsonResponse({ ok: true, ...hit, resolved_url: nextUrl });
          const nextParsed = new URL(nextUrl);
          if (!isAllowedGoogleMapsHost(nextParsed.hostname)) {
            return jsonResponse({ ok: false, error: "Redirect left Google Maps domain." }, 400);
          }
          currentUrl = nextUrl;
          continue;
        }
        const html = await res.text();
        const hitUrl = extractCoordsFromMapsText(currentUrl);
        if (hitUrl) return jsonResponse({ ok: true, ...hitUrl, resolved_url: currentUrl });
        const hitBody = extractCoordsFromMapsText(html.slice(0, 80000));
        if (hitBody) return jsonResponse({ ok: true, ...hitBody, resolved_url: currentUrl });
        break;
      }
      return jsonResponse({ ok: false, error: "Could not find coordinates inside that Maps link. Try dragging the pin on the map." }, 422);
    } catch (err) {
      return jsonResponse({ ok: false, error: "Link lookup failed: " + err.message }, 500);
    }
  }

  // Faculty Live Rotating 60-sec Classroom Code + QR URL


  // =========================================================================
  // PHASE 2: MASTER ADMIN + MAX 2 SUB-ADMINS MANAGEMENT
  // =========================================================================
  if (path === "/api/admin/admins" && request.method === "GET") {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "admin") return jsonResponse({ ok: false, error: "Admin access required" }, 401);
    if (!isD1Enabled(env)) return jsonResponse({ ok: false, error: "Cloudflare D1 is required." }, 503);
    try {
      await ensureGeoTables(env);
      const res = await env.DB.prepare(
        "SELECT email, name, admin_tier, status, created_at FROM admin_users ORDER BY admin_tier ASC, created_at ASC"
      ).all();
      const admins = res.results || [];
      return jsonResponse({
        ok: true,
        my_tier: auth.admin_tier || "master",
        my_email: auth.email || "admin@quantumlearnings.in",
        master_count: admins.filter((a) => a.admin_tier === "master").length,
        sub_count: admins.filter((a) => a.admin_tier === "sub").length,
        max_sub: 2,
        admins,
      });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }

  if (path === "/api/admin/admins" && request.method === "POST") {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "admin" || auth.admin_tier !== "master") {
      return jsonResponse({ ok: false, error: "Only the Master Admin can add or manage Admin accounts." }, 403);
    }
    if (!isD1Enabled(env)) return jsonResponse({ ok: false, error: "Cloudflare D1 is required." }, 503);
    try {
      await ensureGeoTables(env);
      const accessToken = await getGoogleAccessToken(env);
      await ensureSheetTab(studentSheetId, SHEET_TABS.faculty, accessToken);
      const body = await request.json();
      const name = String(body.name || "").trim();
      const email = String(body.email || "").trim().toLowerCase();
      const password = String(body.password || "").trim();
      const tier = body.admin_tier === "master" ? "master" : "sub";
      if (!name || !email || !email.includes("@") || password.length < 6) {
        return jsonResponse({ ok: false, error: "Valid name, email, and password (min 6 chars) are required." }, 400);
      }

      const existing = await env.DB.prepare("SELECT email, admin_tier FROM admin_users").all();
      const list = existing.results || [];
      if (list.some((a) => String(a.email).toLowerCase() === email)) {
        return jsonResponse({ ok: false, error: "An admin with this email already exists." }, 409);
      }
      if (tier === "master" && list.some((a) => a.admin_tier === "master")) {
        return jsonResponse({ ok: false, error: "Only 1 Master Admin account is allowed. Remove or update the existing one first." }, 409);
      }
      if (tier === "sub" && list.filter((a) => a.admin_tier === "sub").length >= 2) {
        return jsonResponse({ ok: false, error: "Maximum of 2 Sub-Admin accounts allowed. Remove one before adding another." }, 409);
      }

      const pwHash = await sha256Hex(`${email}:${password}`);
      await env.DB.prepare(
        "INSERT INTO admin_users (email, name, password_hash, admin_tier, status, created_at) VALUES (?, ?, ?, ?, 'Active', ?)"
      ).bind(email, name, pwHash, tier, istNowStr()).run();

      return jsonResponse({
        ok: true,
        message: `${tier === "master" ? "Master Admin" : "Sub-Admin"} "${name}" created.`,
      });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }

  if (path === "/api/admin/admins/delete" && request.method === "POST") {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "admin" || auth.admin_tier !== "master") {
      return jsonResponse({ ok: false, error: "Only the Master Admin can remove Admin accounts." }, 403);
    }
    if (!isD1Enabled(env)) return jsonResponse({ ok: false, error: "Cloudflare D1 is required." }, 503);
    try {
      await ensureGeoTables(env);
      const body = await request.json();
      const targetEmail = String(body.email || "").trim().toLowerCase();
      if (!targetEmail) return jsonResponse({ ok: false, error: "Email is required." }, 400);
      await env.DB.prepare("DELETE FROM admin_users WHERE LOWER(email) = ?").bind(targetEmail).run();
      return jsonResponse({ ok: true, message: `Removed admin account ${targetEmail}.` });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }

  // =========================================================================
  // PHASE 4: DAILY BATCH USAGE TRACKER & INACTIVITY ALERT EMAILS
  // =========================================================================
  if (path === "/api/admin/usage" && request.method === "GET") {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "admin") return jsonResponse({ ok: false, error: "Admin access required" }, 401);
    if (!isD1Enabled(env)) return jsonResponse({ ok: false, error: "Cloudflare D1 is required." }, 503);
    try {
      await ensureGeoTables(env);
      const ist = getIstParts();
      const targetDate = String(url.searchParams.get("date") || ist.dateStr).trim();
      const [batches, stuRes, facRes, actRes] = await Promise.all([
        getBatchRowsHybrid(env, studentSheetId),
        env.DB.prepare("SELECT email, name, batch, donor FROM students ORDER BY name ASC").all(),
        env.DB.prepare("SELECT email, name, donors FROM faculty ORDER BY name ASC").all(),
        env.DB.prepare("SELECT * FROM user_activity_logs WHERE act_date = ?").bind(targetDate).all(),
      ]);
      const students = stuRes.results || [];
      const faculty = facRes.results || [];
      const actMap = new Map((actRes.results || []).map((a) => [String(a.user_email || "").toLowerCase(), a]));

      const batchStats = batches.map((b) => {
        const bKey = String(b.name || "").trim().toLowerCase();
        const bStudents = students.filter((s) => String(s.batch || "").trim().toLowerCase() === bKey);
        const activeStu = [];
        const inactiveStu = [];
        for (const s of bStudents) {
          const em = String(s.email || "").toLowerCase();
          const hit = actMap.get(em);
          if (hit) activeStu.push({ email: s.email, name: s.name, first_seen_at: hit.first_seen_at, last_seen_at: hit.last_seen_at, hits: hit.hit_count });
          else inactiveStu.push({ email: s.email, name: s.name });
        }
        const fEmail = String(b.faculty_email || "").trim().toLowerCase();
        const fHit = fEmail ? actMap.get(fEmail) : null;
        return {
          batch_name: b.name,
          donor: b.donor,
          faculty_email: fEmail,
          faculty_name: b.faculty_name || "",
          faculty_active: Boolean(fHit),
          faculty_pct: fEmail ? (fHit ? 100 : 0) : null,
          faculty_last_seen: fHit?.last_seen_at || "",
          student_total: bStudents.length,
          student_active: activeStu.length,
          student_pct: bStudents.length ? Math.round((activeStu.length / bStudents.length) * 100) : 0,
          active_students: activeStu,
          inactive_students: inactiveStu,
        };
      });

      const activeStuTotal = students.filter((s) => actMap.has(String(s.email || "").toLowerCase())).length;
      const activeFacTotal = faculty.filter((f) => actMap.has(String(f.email || "").toLowerCase())).length;

      // Also build last 7 dates summary for quick date pills
      const sevenDates = [];
      for (let i = 0; i < 7; i++) {
        sevenDates.push(new Date(Date.now() + 5.5 * 3600 * 1000 - i * 86400 * 1000).toISOString().slice(0, 10));
      }

      return jsonResponse({
        ok: true,
        date: targetDate,
        quick_dates: sevenDates,
        overall: {
          students_total: students.length,
          students_active: activeStuTotal,
          students_pct: students.length ? Math.round((activeStuTotal / students.length) * 100) : 0,
          faculty_total: faculty.length,
          faculty_active: activeFacTotal,
          faculty_pct: faculty.length ? Math.round((activeFacTotal / faculty.length) * 100) : 0,
        },
        batches: batchStats,
      });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }

  if (path === "/api/admin/usage-inactive" && request.method === "GET") {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "admin") return jsonResponse({ ok: false, error: "Admin access required" }, 401);
    if (!isD1Enabled(env)) return jsonResponse({ ok: false, error: "Cloudflare D1 is required." }, 503);
    try {
      await ensureGeoTables(env);
      const daysThreshold = Math.max(1, Math.min(30, Number(url.searchParams.get("days")) || 3));
      const ist = getIstParts();
      const todayMs = Date.parse(`${ist.dateStr}T00:00:00Z`);

      const [stuRes, facRes, lastRes, sentRes] = await Promise.all([
        env.DB.prepare("SELECT email, name, batch, donor FROM students ORDER BY batch ASC, name ASC").all(),
        env.DB.prepare("SELECT email, name, donors FROM faculty ORDER BY name ASC").all(),
        env.DB.prepare("SELECT user_email, MAX(act_date) AS last_date FROM user_activity_logs GROUP BY user_email").all(),
        env.DB.prepare("SELECT recipient_email FROM inactivity_alert_logs WHERE sent_date = ?").bind(ist.dateStr).all(),
      ]);
      const lastMap = new Map((lastRes.results || []).map((r) => [String(r.user_email || "").toLowerCase(), r.last_date]));
      const sentTodaySet = new Set((sentRes.results || []).map((r) => String(r.recipient_email || "").toLowerCase()));

      const calcDays = (lastDate) => {
        if (!lastDate) return 999;
        const dMs = Date.parse(`${lastDate}T00:00:00Z`);
        return Number.isNaN(dMs) ? 999 : Math.max(0, Math.round((todayMs - dMs) / 86400000));
      };

      const inactive = [];
      for (const s of stuRes.results || []) {
        const em = String(s.email || "").toLowerCase();
        const ld = lastMap.get(em) || "";
        const d = calcDays(ld);
        if (d >= daysThreshold) {
          inactive.push({ email: s.email, name: s.name, role: "student", batch: s.batch || "", donor: s.donor || "", last_active: ld || "Never", days_inactive: d, alerted_today: sentTodaySet.has(em) });
        }
      }
      for (const f of facRes.results || []) {
        const em = String(f.email || "").toLowerCase();
        const ld = lastMap.get(em) || "";
        const d = calcDays(ld);
        if (d >= daysThreshold) {
          inactive.push({ email: f.email, name: f.name, role: "faculty", batch: "All Assigned", donor: f.donors || "", last_active: ld || "Never", days_inactive: d, alerted_today: sentTodaySet.has(em) });
        }
      }
      inactive.sort((a, b) => b.days_inactive - a.days_inactive);
      return jsonResponse({ ok: true, days_threshold: daysThreshold, today: ist.dateStr, count: inactive.length, users: inactive });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }

  if (path === "/api/admin/send-inactivity-alerts" && request.method === "POST") {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "admin") return jsonResponse({ ok: false, error: "Admin access required" }, 401);
    if (!isD1Enabled(env)) return jsonResponse({ ok: false, error: "Cloudflare D1 is required." }, 503);
    try {
      await ensureGeoTables(env);
      const body = await request.json().catch(() => ({}));
      const dryRun = Boolean(body.dry_run);
      const daysThreshold = Math.max(1, Math.min(30, Number(body.days) || 3));
      const filterEmails = Array.isArray(body.emails) && body.emails.length
        ? new Set(body.emails.map((e) => String(e).trim().toLowerCase()))
        : null;
      const ist = getIstParts();
      const todayMs = Date.parse(`${ist.dateStr}T00:00:00Z`);

      const [stuRes, facRes, lastRes, sentRes] = await Promise.all([
        env.DB.prepare("SELECT email, name, batch FROM students").all(),
        env.DB.prepare("SELECT email, name FROM faculty").all(),
        env.DB.prepare("SELECT user_email, MAX(act_date) AS last_date FROM user_activity_logs GROUP BY user_email").all(),
        env.DB.prepare("SELECT recipient_email FROM inactivity_alert_logs WHERE sent_date = ?").bind(ist.dateStr).all(),
      ]);
      const lastMap = new Map((lastRes.results || []).map((r) => [String(r.user_email || "").toLowerCase(), r.last_date]));
      const sentTodaySet = new Set((sentRes.results || []).map((r) => String(r.recipient_email || "").toLowerCase()));
      const calcDays = (ld) => (!ld ? 999 : Math.max(0, Math.round((todayMs - Date.parse(`${ld}T00:00:00Z`)) / 86400000)));

      const candidates = [];
      for (const s of stuRes.results || []) {
        const em = String(s.email || "").toLowerCase();
        if (filterEmails && !filterEmails.has(em)) continue;
        if (sentTodaySet.has(em)) continue;
        const d = calcDays(lastMap.get(em));
        if (d >= daysThreshold) candidates.push({ email: s.email, name: s.name || "Student", role: "student", batch: s.batch || "", days: d });
      }
      for (const f of facRes.results || []) {
        const em = String(f.email || "").toLowerCase();
        if (filterEmails && !filterEmails.has(em)) continue;
        if (sentTodaySet.has(em)) continue;
        const d = calcDays(lastMap.get(em));
        if (d >= daysThreshold) candidates.push({ email: f.email, name: f.name || "Faculty", role: "faculty", batch: "", days: d });
      }

      if (dryRun || !candidates.length) {
        return jsonResponse({ ok: true, dry_run: dryRun, eligible: candidates.length, sent: 0, message: candidates.length ? `Ready to alert ${candidates.length} inactive user(s).` : "No eligible inactive users left to alert today." });
      }

      const portalOrigin = new URL(request.url).origin;
      const stuList = candidates.filter((c) => c.role === "student");
      const facList = candidates.filter((c) => c.role === "faculty");
      let totalSent = 0;

      if (stuList.length) {
        const r = await sendBrevoEmail(
          env,
          stuList,
          "Reminder: Stay Active on Quantum Learnings Portal",
          `<div style="font-family:Arial,sans-serif;max-width:600px;margin:auto;padding:20px;border:1px solid #e2e8f0;border-radius:10px;">
            <h2 style="color:#0a558c;margin-top:0;">We noticed you haven't logged in recently</h2>
            <p>Hi Student,</p>
            <p>You haven't accessed the Quantum Learnings Portal for <strong>${daysThreshold}+ days</strong>. Daily verified fresher jobs, topic assessments, and attendance tracking are waiting for you.</p>
            <p style="margin:20px 0;"><a href="${portalOrigin}" style="background:#0a558c;color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:bold;">Open Portal Now</a></p>
            <p style="color:#64748b;font-size:12px;">Quantum Learnings Placement &amp; Training Team</p>
          </div>`
        );
        totalSent += r.sent || 0;
      }
      if (facList.length) {
        const r = await sendBrevoEmail(
          env,
          facList,
          "Action Needed: Regular Portal Usage Reminder (Faculty)",
          `<div style="font-family:Arial,sans-serif;max-width:600px;margin:auto;padding:20px;border:1px solid #e2e8f0;border-radius:10px;">
            <h2 style="color:#1e1b4b;margin-top:0;">Faculty Portal Activity Reminder</h2>
            <p>Hi Trainer,</p>
            <p>Please log in regularly to update batch attendance, mark covered topics, and review student assessment scores &amp; feedback.</p>
            <p style="margin:20px 0;"><a href="${portalOrigin}" style="background:#0d9488;color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:bold;">Open Faculty Portal</a></p>
            <p style="color:#64748b;font-size:12px;">Quantum Learnings Admin Team</p>
          </div>`
        );
        totalSent += r.sent || 0;
      }

      const logStmts = candidates.map((c) =>
        env.DB.prepare(
          "INSERT INTO inactivity_alert_logs (sent_at, sent_date, recipient_email, role, days_inactive, batch_name, sent_by) VALUES (?, ?, ?, ?, ?, ?, ?)"
        ).bind(ist.fullStr, ist.dateStr, c.email.toLowerCase(), c.role, c.days, c.batch, auth.email || "admin")
      );
      for (let i = 0; i < logStmts.length; i += 50) await env.DB.batch(logStmts.slice(i, i + 50));

      return jsonResponse({ ok: true, sent: totalSent, logged: candidates.length, message: `Sent inactivity alert emails to ${totalSent} user(s) (${stuList.length} student, ${facList.length} faculty).` });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }

  // =========================================================================
  // PHASE 5: ANONYMOUS WEEKLY FEEDBACK ANALYTICS & SHARE WITH FACULTY
  // =========================================================================
  if (path === "/api/admin/feedback-analytics" && request.method === "GET") {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "admin") return jsonResponse({ ok: false, error: "Admin access required" }, 401);
    if (!isD1Enabled(env)) return jsonResponse({ ok: false, error: "Cloudflare D1 is required." }, 503);
    try {
      await ensureGeoTables(env);
      const batchFilter = String(url.searchParams.get("batch") || "").trim();
      const weekFilter = String(url.searchParams.get("week") || "").trim();
      const allRes = await env.DB.prepare(
        "SELECT week_key, batch_name, donor, faculty_email, faculty_name, q_concepts, q_explanation, q_practicals, q_doubts, q_theory_pct, q_interview_qns, q_on_time, suggestions, submitted_at FROM weekly_feedback ORDER BY id DESC"
      ).all();
      const allRows = allRes.results || [];
      const weeks = [...new Set(allRows.map((r) => r.week_key).filter(Boolean))].sort().reverse();
      const curWeek = getIstWeekKey();
      if (!weeks.includes(curWeek)) weeks.unshift(curWeek);
      const batches = [...new Set(allRows.map((r) => r.batch_name).filter(Boolean))].sort();

      const filtered = allRows.filter((r) => {
        if (batchFilter && String(r.batch_name || "").toLowerCase() !== batchFilter.toLowerCase()) return false;
        if (weekFilter && r.week_key !== weekFilter) return false;
        return true;
      });

      const byBatchMap = new Map();
      for (const r of filtered) {
        const k = String(r.batch_name || "").trim();
        if (!byBatchMap.has(k)) byBatchMap.set(k, { batch_name: k, donor: r.donor || "", faculty_email: r.faculty_email || "", faculty_name: r.faculty_name || "", rows: [] });
        byBatchMap.get(k).rows.push(r);
      }
      const byBatch = [...byBatchMap.values()].map((g) => ({
        batch_name: g.batch_name,
        donor: g.donor,
        faculty_email: g.faculty_email,
        faculty_name: g.faculty_name,
        ...summarizeFeedbackRows(g.rows),
      }));

      return jsonResponse({
        ok: true,
        current_week: curWeek,
        weeks,
        batches,
        overall: summarizeFeedbackRows(filtered),
        by_batch: byBatch,
      });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }

  if (path === "/api/admin/share-feedback-faculty" && request.method === "POST") {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "admin") return jsonResponse({ ok: false, error: "Admin access required" }, 401);
    if (!isD1Enabled(env)) return jsonResponse({ ok: false, error: "Cloudflare D1 is required." }, 503);
    try {
      await ensureGeoTables(env);
      const body = await request.json();
      const batchName = String(body.batch_name || "").trim();
      const weekKey = String(body.week_key || "").trim();
      if (!batchName) return jsonResponse({ ok: false, error: "batch_name is required." }, 400);

      const allBatches = await getBatchRowsHybrid(env, studentSheetId);
      const bat = allBatches.find((b) => String(b.name || "").trim().toLowerCase() === batchName.toLowerCase());
      const facEmail = String(body.faculty_email || bat?.faculty_email || "").trim().toLowerCase();
      if (!facEmail) return jsonResponse({ ok: false, error: `No faculty email mapped to batch "${batchName}".` }, 400);

      const res = weekKey
        ? await env.DB.prepare("SELECT * FROM weekly_feedback WHERE LOWER(batch_name) = ? AND week_key = ? ORDER BY id DESC").bind(batchName.toLowerCase(), weekKey).all()
        : await env.DB.prepare("SELECT * FROM weekly_feedback WHERE LOWER(batch_name) = ? ORDER BY id DESC").bind(batchName.toLowerCase()).all();
      const summary = summarizeFeedbackRows(res.results || []);
      if (!summary.count) return jsonResponse({ ok: false, error: "No anonymous feedback responses found for this selection." }, 404);

      const a = summary.averages;
      const sugHtml = summary.suggestions.length
        ? `<ul>${summary.suggestions.map((s) => `<li>${String(s.text).replace(/</g, "&lt;")} <em style="color:#64748b;">(${s.week_key})</em></li>`).join("")}</ul>`
        : "<p><em>No written suggestions submitted.</em></p>";

      const emailRes = await sendBrevoEmail(
        env,
        [{ email: facEmail, name: bat?.faculty_name || "Faculty" }],
        `Consolidated Anonymous Feedback: ${batchName}${weekKey ? ` (${weekKey})` : ""}`,
        `<div style="font-family:Arial,sans-serif;max-width:640px;margin:auto;padding:20px;border:1px solid #e2e8f0;border-radius:10px;">
          <h2 style="color:#1e1b4b;margin-top:0;">Anonymous Weekly Feedback Summary</h2>
          <p><strong>Batch:</strong> ${batchName} &nbsp;|&nbsp; <strong>Period:</strong> ${weekKey || "All Weeks"} &nbsp;|&nbsp; <strong>Responses:</strong> ${summary.count}</p>
          <p style="font-size:12px;color:#64748b;">Student identities are completely concealed — only batch-level aggregated data is shared.</p>
          <table style="width:100%;border-collapse:collapse;margin:14px 0;font-size:14px;">
            <tr><td style="padding:7px;border-bottom:1px solid #e2e8f0;">Concepts Taught Well</td><td style="padding:7px;border-bottom:1px solid #e2e8f0;font-weight:bold;">${a.concepts} / 5</td></tr>
            <tr><td style="padding:7px;border-bottom:1px solid #e2e8f0;">Explanation Quality</td><td style="padding:7px;border-bottom:1px solid #e2e8f0;font-weight:bold;">${a.explanation} / 5</td></tr>
            <tr><td style="padding:7px;border-bottom:1px solid #e2e8f0;">Practicals Covered Properly</td><td style="padding:7px;border-bottom:1px solid #e2e8f0;font-weight:bold;">${a.practicals} / 5</td></tr>
            <tr><td style="padding:7px;border-bottom:1px solid #e2e8f0;">Doubts &amp; Difficulties Addressed</td><td style="padding:7px;border-bottom:1px solid #e2e8f0;font-weight:bold;">${a.doubts} / 5</td></tr>
            <tr><td style="padding:7px;border-bottom:1px solid #e2e8f0;">Theory vs Practical Split</td><td style="padding:7px;border-bottom:1px solid #e2e8f0;font-weight:bold;">${a.theory_pct}% Theory / ${a.practical_pct}% Practical</td></tr>
            <tr><td style="padding:7px;border-bottom:1px solid #e2e8f0;">Interview Questions Discussed</td><td style="padding:7px;border-bottom:1px solid #e2e8f0;font-weight:bold;">${a.interview_qns} / 5</td></tr>
            <tr><td style="padding:7px;border-bottom:1px solid #e2e8f0;">Classes Starting on Time</td><td style="padding:7px;border-bottom:1px solid #e2e8f0;font-weight:bold;">${a.on_time} / 5</td></tr>
            <tr><td style="padding:7px;"><strong>Overall Average</strong></td><td style="padding:7px;font-weight:bold;color:#0d9488;">${a.overall} / 5</td></tr>
          </table>
          <h3 style="margin-bottom:6px;">Suggestions &amp; Scope for Improvisation</h3>
          ${sugHtml}
        </div>`
      );
      return jsonResponse({ ok: true, sent: emailRes.sent || 0, email: facEmail, message: `Consolidated anonymous feedback emailed to ${facEmail}.` });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }

  // CSR Daily Batch Photo Proofs — Client Audit & Missing Proof Compliance View
  if (path === "/api/admin/class-photos" && request.method === "GET") {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "admin") return jsonResponse({ ok: false, error: "Admin access required" }, 401);
    const attDate = String(url.searchParams.get("date") || getIstParts().dateStr).trim();
    const donorF = String(url.searchParams.get("donor") || "").trim().toLowerCase();
    const batchF = String(url.searchParams.get("batch") || "").trim().toLowerCase();
    try {
      await ensureGeoTables(env);
      const clauses = [];
      const binds = [];
      if (attDate && attDate !== "all") { clauses.push("att_date = ?"); binds.push(attDate); }
      if (donorF) { clauses.push("LOWER(donor) = ?"); binds.push(donorF); }
      if (batchF) { clauses.push("LOWER(batch_name) = ?"); binds.push(batchF); }
      const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
      const [photosRes, batRes] = await Promise.all([
        env.DB.prepare(`SELECT * FROM batch_daily_photos ${where} ORDER BY att_date DESC, id DESC LIMIT 300`).bind(...binds).all(),
        env.DB.prepare("SELECT name, donor, faculty_name, faculty_email FROM batches ORDER BY donor, name").all(),
      ]);
      const photos = photosRes.results || [];
      const allBatches = (batRes.results || []).filter((b) => {
        if (donorF && String(b.donor || "").toLowerCase() !== donorF) return false;
        if (batchF && String(b.name || "").toLowerCase() !== batchF) return false;
        return true;
      });
      const uploadedSet = new Set(photos.map((p) => String(p.batch_name || "").toLowerCase()));
      const missingBatches = attDate !== "all"
        ? allBatches.filter((b) => !uploadedSet.has(String(b.name || "").toLowerCase()))
        : [];
      return jsonResponse({
        ok: true,
        att_date: attDate,
        photos,
        missing_batches: missingBatches,
        summary: {
          total_batches: allBatches.length,
          uploaded_batches: allBatches.length - missingBatches.length,
          missing_batches: missingBatches.length,
          total_photos: photos.length,
        },
      });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }

  return null;
}
