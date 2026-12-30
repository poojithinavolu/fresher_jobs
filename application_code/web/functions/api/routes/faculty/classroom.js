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


export async function handleFacultyClassroom(context, url, path, cfg) {
  const { request, env } = context;
  const { owner, repo, workflow, studentSheetId } = cfg;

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

      const facEmail = String(auth.email || "faculty@quantumlearnings.in").trim().toLowerCase();
      let facName = String(body.faculty_name || "").trim();
      if (!facName && isD1Enabled(env) && facEmail && facEmail !== "faculty@quantumlearnings.in") {
        const facRow = await env.DB.prepare("SELECT name FROM faculty WHERE LOWER(email) = ? LIMIT 1").bind(facEmail).first().catch(() => null);
        if (facRow?.name) facName = String(facRow.name).trim();
      }
      if (!facName) facName = facEmail;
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
