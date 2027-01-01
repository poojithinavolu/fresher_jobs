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


export async function handleFacultyDashboardAttendance(context, url, path, cfg) {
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
        const facEmail = String(auth.email || "").trim().toLowerCase();
        const [batRes, stuCountsRes, topAgg, currAgg, asmAgg, topByBatchRes, currByBatchRes, asmByBatchRes] = await Promise.all([
          isGeneric
            ? env.DB.prepare("SELECT * FROM batches ORDER BY created_at DESC").all()
            : env.DB.prepare("SELECT * FROM batches WHERE LOWER(faculty_email) = ? ORDER BY created_at DESC").bind(facEmail).all(),
          env.DB.prepare("SELECT LOWER(TRIM(batch)) AS batch_key, COUNT(*) AS cnt FROM students WHERE email IS NOT NULL AND TRIM(email) != '' AND batch IS NOT NULL AND TRIM(batch) != '' GROUP BY LOWER(TRIM(batch))").all(),
          isGeneric
            ? env.DB.prepare("SELECT COUNT(*) AS total, SUM(CASE WHEN LOWER(status) = 'covered' THEN 1 ELSE 0 END) AS covered FROM topics").first()
            : env.DB.prepare("SELECT COUNT(*) AS total, SUM(CASE WHEN LOWER(status) = 'covered' THEN 1 ELSE 0 END) AS covered FROM topics WHERE LOWER(faculty_email) = ?").bind(facEmail).first(),
          (isGeneric
            ? env.DB.prepare("SELECT COUNT(*) AS total, SUM(CASE WHEN LOWER(status) = 'covered' THEN 1 ELSE 0 END) AS covered FROM curriculum_subtopics").first()
            : env.DB.prepare("SELECT COUNT(*) AS total, SUM(CASE WHEN LOWER(status) = 'covered' THEN 1 ELSE 0 END) AS covered FROM curriculum_subtopics WHERE LOWER(faculty_email) = ?").bind(facEmail).first()
          ).catch(() => ({ total: 0, covered: 0 })),
          isGeneric
            ? env.DB.prepare("SELECT COUNT(*) AS cnt FROM assessments").first()
            : env.DB.prepare("SELECT COUNT(*) AS cnt FROM assessments WHERE LOWER(faculty_email) = ?").bind(facEmail).first(),
          (isGeneric
            ? env.DB.prepare("SELECT LOWER(TRIM(batch)) AS batch_key, COUNT(*) AS total, SUM(CASE WHEN LOWER(status) = 'covered' THEN 1 ELSE 0 END) AS covered FROM topics GROUP BY LOWER(TRIM(batch))").all()
            : env.DB.prepare("SELECT LOWER(TRIM(batch)) AS batch_key, COUNT(*) AS total, SUM(CASE WHEN LOWER(status) = 'covered' THEN 1 ELSE 0 END) AS covered FROM topics WHERE LOWER(faculty_email) = ? GROUP BY LOWER(TRIM(batch))").bind(facEmail).all()
          ).catch(() => ({ results: [] })),
          (isGeneric
            ? env.DB.prepare("SELECT LOWER(TRIM(batch_name)) AS batch_key, COUNT(*) AS total, SUM(CASE WHEN LOWER(status) = 'covered' THEN 1 ELSE 0 END) AS covered FROM curriculum_subtopics GROUP BY LOWER(TRIM(batch_name))").all()
            : env.DB.prepare("SELECT LOWER(TRIM(batch_name)) AS batch_key, COUNT(*) AS total, SUM(CASE WHEN LOWER(status) = 'covered' THEN 1 ELSE 0 END) AS covered FROM curriculum_subtopics WHERE LOWER(faculty_email) = ? GROUP BY LOWER(TRIM(batch_name))").bind(facEmail).all()
          ).catch(() => ({ results: [] })),
          (isGeneric
            ? env.DB.prepare("SELECT LOWER(TRIM(batch)) AS batch_key, COUNT(*) AS cnt FROM assessments GROUP BY LOWER(TRIM(batch))").all()
            : env.DB.prepare("SELECT LOWER(TRIM(batch)) AS batch_key, COUNT(*) AS cnt FROM assessments WHERE LOWER(faculty_email) = ? GROUP BY LOWER(TRIM(batch))").bind(facEmail).all()
          ).catch(() => ({ results: [] })),
        ]);
        const batRows = batRes.results || [];
        const hasAnyBatches = batRows.length > 0 || !isGeneric;
        if (hasAnyBatches) {
          const countByBatch = {};
          let totalStudents = 0;
          for (const row of stuCountsRes.results || []) {
            const c = Number(row.cnt || 0);
            if (row.batch_key) countByBatch[row.batch_key] = c;
            totalStudents += c;
          }
          const topByB = {};
          for (const row of topByBatchRes.results || []) {
            if (row.batch_key) topByB[row.batch_key] = { total: Number(row.total || 0), covered: Number(row.covered || 0) };
          }
          const currByB = {};
          for (const row of currByBatchRes.results || []) {
            if (row.batch_key) currByB[row.batch_key] = { total: Number(row.total || 0), covered: Number(row.covered || 0) };
          }
          const asmByB = {};
          for (const row of asmByBatchRes.results || []) {
            if (row.batch_key) asmByB[row.batch_key] = Number(row.cnt || 0);
          }
          const myBatches = batRows
            .filter((r) => r.name)
            .map((r) => {
              const bKey = String(r.name || "").trim().toLowerCase();
              const tB = topByB[bKey] || { total: 0, covered: 0 };
              const cB = currByB[bKey] || { total: 0, covered: 0 };
              return {
                id: r.id,
                name: r.name,
                donor: r.donor,
                faculty_email: r.faculty_email,
                faculty_name: r.faculty_name,
                start_date: r.start_date,
                student_count: countByBatch[bKey] || 0,
                topics_total: tB.total + cB.total,
                topics_covered: tB.covered + cB.covered,
                assessments_count: asmByB[bKey] || 0,
              };
            });
          const myStudentsCount = isGeneric
            ? totalStudents
            : myBatches.reduce((sum, b) => sum + Number(b.student_count || 0), 0);
          return jsonResponse({
            ok: true,
            batches: myBatches,
            stats: {
              batches: myBatches.length,
              students: myStudentsCount,
              topics_total: Number(topAgg?.total || 0) + Number(currAgg?.total || 0),
              topics_covered: Number(topAgg?.covered || 0) + Number(currAgg?.covered || 0),
              assessments: Number(asmAgg?.cnt || 0),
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
          const batchLower = batch.toLowerCase();
          const stuWhere = [];
          const stuBinds = [];
          stuWhere.push("email IS NOT NULL AND TRIM(email) != ''");
          if (batch) {
            stuWhere.push("LOWER(TRIM(batch)) = ?");
            stuBinds.push(batchLower);
          }
          if (donor) {
            stuWhere.push("LOWER(TRIM(donor)) = ?");
            stuBinds.push(donor.toLowerCase());
          }
          const stuSql = `SELECT name, email, donor, batch FROM students WHERE ${stuWhere.join(" AND ")} ORDER BY name ASC`;
          const attSql = batch
            ? "SELECT att_date, batch, donor, student_email, student_name, status, marked_at FROM attendance WHERE LOWER(TRIM(batch)) = ? ORDER BY id DESC LIMIT 50"
            : "SELECT att_date, batch, donor, student_email, student_name, status, marked_at FROM attendance ORDER BY id DESC LIMIT 50";

          const [stuRes, attRes, geoCfgRow, geoAttRes, devRes, blockedRes] = await Promise.all([
            env.DB.prepare(stuSql).bind(...stuBinds).all(),
            batch ? env.DB.prepare(attSql).bind(batchLower).all() : env.DB.prepare(attSql).all(),
            batch ? env.DB.prepare("SELECT * FROM batch_geofences WHERE LOWER(batch_name) = ? LIMIT 1").bind(batchLower).first() : Promise.resolve(null),
            batch ? env.DB.prepare("SELECT * FROM geo_attendance WHERE att_date = ? AND LOWER(batch_name) = ?").bind(attDate, batchLower).all() : Promise.resolve({ results: [] }),
            batch ? env.DB.prepare("SELECT user_email, device_label, bound_at FROM student_devices").all().catch(() => ({ results: [] })) : Promise.resolve({ results: [] }),
            batch
              ? env.DB.prepare(
                  `SELECT user_email, slot, event_type, reason, device_label, created_at FROM geo_device_logs
                   WHERE att_date = ? AND LOWER(batch_name) = ? AND event_type LIKE 'BLOCKED_%'
                   ORDER BY id DESC LIMIT 25`
                ).bind(attDate, batchLower).all().catch(() => ({ results: [] }))
              : Promise.resolve({ results: [] }),
          ]);
          const geoByEmail = new Map();
          const boundByEmail = new Map();
          let facultyGeo = null;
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
          const blockedAttempts = blockedRes.results || [];
          const students = (stuRes.results || []).map((r) => {
            const em = String(r.email || "").trim().toLowerCase();
            const g = geoByEmail.get(em) || null;
            const dev = boundByEmail.get(em) || null;
            return {
              name: r.name || "",
              email: r.email || "",
              donor: r.donor || "",
              batch: r.batch || "",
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
          const history = (attRes.results || []).map((r) => ({
            date: r.att_date,
            batch: r.batch,
            donor: r.donor,
            email: r.student_email,
            name: r.student_name,
            status: r.status,
            marked_at: r.marked_at,
          }));
          return jsonResponse({
            ok: true,
            date: attDate,
            students,
            history,
            faculty_geo: facultyGeo,
            geofence: geoCfgRow ? normalizeGeoConfigRow(geoCfgRow) : null,
            blocked_attempts: blockedAttempts,
          });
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


  return null;
}
