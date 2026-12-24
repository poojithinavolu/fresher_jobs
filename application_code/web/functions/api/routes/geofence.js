import {
  SEVENTY_TWO_HOURS_MS,
  DEFAULT_CONFIG,
  DEFAULT_WEBAPP_URL,
  DEFAULT_PROOF_FOLDER_ID,
  SHEET_TABS,
  MAX_GPS_ACCURACY_M,
  DEFAULT_ACTIVE_DAYS,
  getIstParts,
  parseHhMm,
  haversineMeters,
  computeGeoWindow,
  computeGeoStatus,
  normalizeGeoConfigRow,
  generateRandomSecretHex,
  computeClassroomPin,
  verifyClassroomPin,
  isAllowedGoogleMapsHost,
  extractCoordsFromMapsText,
  istNowStr,
  makeId,
  jsonResponse,
  sha256Hex,
  normalizePhone,
  parseJobTimestampMs,
} from "../lib/config.js";
import {
  signRoleToken,
  signStudentToken,
  verifyStudentToken,
  resolveAuth,
  resolveRole,
  githubHeaders,
} from "../lib/auth.js";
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
  fetchGithubJsonFile,
} from "../lib/sheets.js";
import {
  isD1Enabled,
  bgMirror,
  ensureGeoTables,
  checkAndBindStudentDevice,
  getGeoConfigMapFromD1,
  getBatchRowsHybrid,
  syncSheetsToD1,
} from "../lib/db.js";

export async function handleGeofenceRoutes(context, url, path, cfg) {
  const { request, env } = context;
  const { owner, repo, workflow, studentSheetId } = cfg;

  if (path === "/api/geofence/status" && request.method === "GET") {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "student" && auth.role !== "faculty") {
      return jsonResponse({ ok: false, error: "Student or Faculty login required." }, 401);
    }
    if (!isD1Enabled(env)) {
      return jsonResponse({ ok: true, server_ist: getIstParts().fullStr, batches: [], history: [], note: "D1 disabled" });
    }
    try {
      await ensureGeoTables(env);
      const ist = getIstParts();
      let targetBatchNames = [];
      let userEmail = (auth.email || "").toLowerCase();
      let userName = "";

      if (auth.role === "student") {
        if (!userEmail) {
          return jsonResponse({ ok: true, server_ist: ist.fullStr, date: ist.dateStr, needs_individual_login: true, batches: [], history: [] });
        }
        const stu = await env.DB.prepare("SELECT name, batch, donor FROM students WHERE LOWER(email) = ? LIMIT 1").bind(userEmail).first();
        if (!stu && env.GOOGLE_SERVICE_ACCOUNT_JSON) {
          const tok = await getGoogleAccessToken(env);
          const rows = await sheetsGetValues(studentSheetId, "Sheet1!A2:N", tok);
          const m = rows.find((r) => String(r[2] || "").trim().toLowerCase() === userEmail);
          if (m) {
            userName = m[1] || "Student";
            if (m[13]) targetBatchNames.push(String(m[13]).trim());
          }
        } else if (stu) {
          userName = stu.name || "Student";
          if (stu.batch) targetBatchNames.push(String(stu.batch).trim());
        }
      } else {
        // Faculty
        const isGeneric = !userEmail || userEmail === "faculty@quantumlearnings.in";
        const allBatches = await getBatchRowsHybrid(env, studentSheetId);
        targetBatchNames = allBatches
          .filter((b) => isGeneric || String(b.faculty_email || "").toLowerCase() === userEmail)
          .map((b) => b.name);
        if (!isGeneric) {
          const fac = await env.DB.prepare("SELECT name FROM faculty WHERE LOWER(email) = ? LIMIT 1").bind(userEmail).first();
          userName = fac?.name || "Faculty";
        } else {
          userName = "Faculty Member";
        }
      }

      const geoMap = await getGeoConfigMapFromD1(env);
      const todayRes = userEmail
        ? await env.DB.prepare("SELECT * FROM geo_attendance WHERE att_date = ? AND LOWER(user_email) = ?")
            .bind(ist.dateStr, userEmail).all()
        : { results: [] };
      const todayMap = new Map((todayRes.results || []).map((r) => [String(r.batch_name || "").toLowerCase(), r]));

      const batches = targetBatchNames.map((bName) => {
        const raw = geoMap.get(bName.trim().toLowerCase());
        const geo = normalizeGeoConfigRow(raw, { name: bName });
        const win = computeGeoWindow(geo, ist);
        const rec = todayMap.get(bName.trim().toLowerCase()) || null;
        return {
          batch_name: bName,
          donor: geo.donor,
          geo_enabled: geo.geo_enabled,
          location_label: geo.location_label,
          lat: geo.lat,
          lng: geo.lng,
          radius_m: geo.radius_m,
          class_start_time: geo.class_start_time,
          class_end_time: geo.class_end_time,
          window_min: geo.window_min,
          sheet_url: geo.sheet_url,
          require_pin: geo.require_pin,
          window: win,
          today: rec
            ? {
                check_in_at: rec.check_in_at || "",
                check_in_dist_m: rec.check_in_dist_m ?? null,
                check_out_at: rec.check_out_at || "",
                check_out_dist_m: rec.check_out_dist_m ?? null,
                status: rec.status || "Absent",
                source: rec.source || "GPS",
              }
            : { check_in_at: "", check_in_dist_m: null, check_out_at: "", check_out_dist_m: null, status: "Absent", source: "—" },
        };
      });

      const histRes = userEmail
        ? await env.DB.prepare(
            "SELECT att_date, batch_name, check_in_at, check_in_dist_m, check_out_at, check_out_dist_m, status, source FROM geo_attendance WHERE LOWER(user_email) = ? ORDER BY att_date DESC, id DESC LIMIT 15"
          ).bind(userEmail).all()
        : { results: [] };

      return jsonResponse({
        ok: true,
        server_ist: ist.fullStr,
        server_time: ist.timeStr,
        day: ist.dayName,
        date: ist.dateStr,
        user_name: userName,
        batches,
        history: histRes.results || [],
      });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }

  if (path === "/api/geofence/check-in" && request.method === "POST") {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "student" && auth.role !== "faculty") {
      return jsonResponse({ ok: false, error: "Student or Faculty login required." }, 401);
    }
    if (!auth.email) {
      return jsonResponse({ ok: false, error: "Please log in with your individual email/password for GPS attendance." }, 401);
    }
    if (!isD1Enabled(env)) {
      return jsonResponse({ ok: false, error: "Cloudflare D1 is required for GPS attendance." }, 503);
    }
    try {
      await ensureGeoTables(env);
      const body = await request.json();
      const lat = Number(body.lat);
      const lng = Number(body.lng);
      const accuracyM = Math.round(Number(body.accuracy_m ?? body.accuracy ?? 0));
      const requestedBatch = String(body.batch_name || "").trim();

      if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
        return jsonResponse({ ok: false, error: "Invalid GPS coordinates received." }, 400);
      }
      if (accuracyM > MAX_GPS_ACCURACY_M) {
        return jsonResponse({
          ok: false,
          code: "LOW_ACCURACY",
          accuracy_m: accuracyM,
          error: `GPS accuracy is ±${accuracyM}m (must be ≤ ${MAX_GPS_ACCURACY_M}m). Please enable High Accuracy Location or step closer to a window and retry.`,
        }, 422);
      }

      const userEmail = auth.email.toLowerCase();
      let userName = "";
      let userDonor = "";
      let allowedBatches = [];

      if (auth.role === "student") {
        const stu = await env.DB.prepare("SELECT name, batch, donor FROM students WHERE LOWER(email) = ? LIMIT 1").bind(userEmail).first();
        if (stu) {
          userName = stu.name || "Student";
          userDonor = stu.donor || "";
          if (stu.batch) allowedBatches.push(String(stu.batch).trim());
        } else if (env.GOOGLE_SERVICE_ACCOUNT_JSON) {
          const tok = await getGoogleAccessToken(env);
          const rows = await sheetsGetValues(studentSheetId, "Sheet1!A2:N", tok);
          const m = rows.find((r) => String(r[2] || "").trim().toLowerCase() === userEmail);
          if (m) {
            userName = m[1] || "Student";
            userDonor = m[5] || "";
            if (m[13]) allowedBatches.push(String(m[13]).trim());
          }
        }
      } else {
        const isGeneric = userEmail === "faculty@quantumlearnings.in";
        const allBatches = await getBatchRowsHybrid(env, studentSheetId);
        allowedBatches = allBatches
          .filter((b) => isGeneric || String(b.faculty_email || "").toLowerCase() === userEmail)
          .map((b) => b.name);
        const fac = !isGeneric
          ? await env.DB.prepare("SELECT name, donors FROM faculty WHERE LOWER(email) = ? LIMIT 1").bind(userEmail).first()
          : null;
        userName = fac?.name || "Faculty Member";
        userDonor = fac?.donors || "";
      }

      const targetBatch = requestedBatch
        ? allowedBatches.find((b) => b.toLowerCase() === requestedBatch.toLowerCase()) || ""
        : allowedBatches[0] || "";
      if (!targetBatch) {
        return jsonResponse({ ok: false, code: "NO_BATCH", error: "You are not assigned to this batch." }, 404);
      }

      const geoRow = await env.DB.prepare("SELECT * FROM batch_geofences WHERE LOWER(batch_name) = ? LIMIT 1")
        .bind(targetBatch.toLowerCase()).first();
      if (!geoRow || Number(geoRow.geo_enabled) !== 1 || geoRow.lat === null || geoRow.lng === null) {
        return jsonResponse({ ok: false, code: "GEO_DISABLED", error: `GPS attendance is not configured/enabled for batch "${targetBatch}".` }, 400);
      }

      const ist = getIstParts();
      const win = computeGeoWindow(geoRow, ist);
      if (win.state === "offday") {
        return jsonResponse({ ok: false, code: "OFF_DAY", error: `Today (${ist.dayName}) is not an active class day for ${targetBatch}.` }, 409);
      }
      if (win.state !== "checkin" && win.state !== "checkout" && win.state !== "overlap") {
        return jsonResponse({
          ok: false,
          code: "OUTSIDE_WINDOW",
          window: win,
          server_time: ist.timeStr,
          error: `Outside attendance windows (Server IST: ${ist.timeStr}). Check-In: ${win.checkin_window} | Check-Out: ${win.checkout_window}.`,
        }, 409);
      }

      const distM = haversineMeters(lat, lng, Number(geoRow.lat), Number(geoRow.lng));
      const radiusM = Number(geoRow.radius_m || 150);
      if (distM > radiusM) {
        return jsonResponse({
          ok: false,
          code: "OUTSIDE_RADIUS",
          distance_m: distM,
          radius_m: radiusM,
          accuracy_m: accuracyM,
          error: `You are ${distM}m away from ${geoRow.location_label || targetBatch} (allowed radius: ${radiusM}m). Move closer and retry.`,
        }, 403);
      }

      // Optional Anti-Fake-GPS 60-sec rotating Classroom Code verification (students only)
      if (Number(geoRow.require_pin) === 1 && auth.role === "student") {
        const providedPin = String(body.pin || "").trim();
        if (!providedPin) {
          return jsonResponse({
            ok: false,
            code: "PIN_REQUIRED",
            error: "Enter the 6-digit Classroom Code displayed on your trainer's screen to complete check-in.",
          }, 403);
        }
        const pinOk = await verifyClassroomPin(geoRow.batch_name, geoRow.pin_secret, providedPin);
        if (!pinOk) {
          return jsonResponse({
            ok: false,
            code: "PIN_INVALID",
            error: "Classroom Code is wrong or expired. Check your trainer's screen and try again.",
          }, 403);
        }
      }

      const canonicalBatch = geoRow.batch_name || targetBatch;
      const existing = await env.DB.prepare(
        "SELECT * FROM geo_attendance WHERE att_date = ? AND LOWER(batch_name) = ? AND LOWER(user_email) = ? LIMIT 1"
      ).bind(ist.dateStr, canonicalBatch.toLowerCase(), userEmail).first();

      let slot = win.state;
      if (slot === "overlap") {
        slot = existing?.check_in_at ? "checkout" : "checkin";
      }

      // Anti-proxy: 1-to-1 Account<->Device binding + 1 student per device per window
      // Run BEFORE already_marked check so even repeat attempts from another/Incognito device are blocked & logged!
      const devCheck = await checkAndBindStudentDevice(env, {
        role: auth.role,
        userEmail,
        attDate: ist.dateStr,
        batchName: canonicalBatch,
        slot,
        deviceId: body.device_id,
        deviceLabel: body.device_label || request.headers.get("User-Agent") || "",
        nowStr: ist.fullStr,
      });
      if (!devCheck.ok) {
        return jsonResponse({ ok: false, code: devCheck.code, error: devCheck.error }, devCheck.http);
      }

      if (slot === "checkin" && existing?.check_in_at) {
        return jsonResponse({
          ok: true,
          already_marked: true,
          slot: "check_in",
          distance_m: distM,
          record: existing,
          message: `Check-In already verified at ${existing.check_in_at}.`,
        });
      }
      if (slot === "checkout" && existing?.check_out_at) {
        return jsonResponse({
          ok: true,
          already_marked: true,
          slot: "check_out",
          distance_m: distM,
          record: existing,
          message: `Check-Out already verified at ${existing.check_out_at}.`,
        });
      }

      const newCheckInAt = slot === "checkin" ? ist.fullStr : (existing?.check_in_at || null);
      const newCheckInLat = slot === "checkin" ? lat : (existing?.check_in_lat ?? null);
      const newCheckInLng = slot === "checkin" ? lng : (existing?.check_in_lng ?? null);
      const newCheckInDist = slot === "checkin" ? distM : (existing?.check_in_dist_m ?? null);
      const newCheckInAcc = slot === "checkin" ? accuracyM : (existing?.check_in_acc_m ?? null);

      const newCheckOutAt = slot === "checkout" ? ist.fullStr : (existing?.check_out_at || null);
      const newCheckOutLat = slot === "checkout" ? lat : (existing?.check_out_lat ?? null);
      const newCheckOutLng = slot === "checkout" ? lng : (existing?.check_out_lng ?? null);
      const newCheckOutDist = slot === "checkout" ? distM : (existing?.check_out_dist_m ?? null);
      const newCheckOutAcc = slot === "checkout" ? accuracyM : (existing?.check_out_acc_m ?? null);

      const newStatus = computeGeoStatus(newCheckInAt, newCheckOutAt);
      const donorVal = geoRow.donor || userDonor || "";

      await env.DB.prepare(
        `INSERT INTO geo_attendance
         (att_date, batch_name, donor, user_email, user_name, role, check_in_at, check_in_lat, check_in_lng, check_in_dist_m, check_in_acc_m,
          check_out_at, check_out_lat, check_out_lng, check_out_dist_m, check_out_acc_m, status, source, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'GPS', ?)
         ON CONFLICT(att_date, batch_name, user_email) DO UPDATE SET
           check_in_at = excluded.check_in_at,
           check_in_lat = excluded.check_in_lat,
           check_in_lng = excluded.check_in_lng,
           check_in_dist_m = excluded.check_in_dist_m,
           check_in_acc_m = excluded.check_in_acc_m,
           check_out_at = excluded.check_out_at,
           check_out_lat = excluded.check_out_lat,
           check_out_lng = excluded.check_out_lng,
           check_out_dist_m = excluded.check_out_dist_m,
           check_out_acc_m = excluded.check_out_acc_m,
           status = excluded.status,
           source = 'GPS',
           updated_at = excluded.updated_at`
      ).bind(
        ist.dateStr, canonicalBatch, donorVal, userEmail, userName, auth.role,
        newCheckInAt, newCheckInLat, newCheckInLng, newCheckInDist, newCheckInAcc,
        newCheckOutAt, newCheckOutLat, newCheckOutLng, newCheckOutDist, newCheckOutAcc,
        newStatus, ist.fullStr
      ).run();

      // Clean 1-row-per-user-per-day upsert to Google Sheets in background
      if (env.GOOGLE_SERVICE_ACCOUNT_JSON) {
        bgMirror(
          context,
          (async () => {
            const accessToken = await getGoogleAccessToken(env);
            await sheetsUpsertRow(
              studentSheetId,
              SHEET_TABS.geoAttendance,
              [0, 1, 3],
              [ist.dateStr, canonicalBatch, userEmail],
              [
                ist.dateStr, canonicalBatch, donorVal, userEmail, userName, auth.role,
                newCheckInAt || "", newCheckInDist ?? "", newCheckOutAt || "", newCheckOutDist ?? "",
                newStatus, "GPS", ist.fullStr,
              ],
              accessToken
            );
          })()
        );
      }

      return jsonResponse({
        ok: true,
        already_marked: false,
        slot: slot === "checkin" ? "check_in" : "check_out",
        distance_m: distM,
        accuracy_m: accuracyM,
        status: newStatus,
        record: {
          att_date: ist.dateStr,
          batch_name: targetBatch,
          check_in_at: newCheckInAt || "",
          check_in_dist_m: newCheckInDist,
          check_out_at: newCheckOutAt || "",
          check_out_dist_m: newCheckOutDist,
          status: newStatus,
          source: "GPS",
        },
        message: `${slot === "checkin" ? "Check-In" : "Check-Out"} verified (${distM}m from location)! Today's status: ${newStatus}.`,
      });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }

  // Short Google Maps URL Resolver (SSRF-safe allowlist)

  if (path === "/api/geofence/sync-offline" && request.method === "POST") {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "student" && auth.role !== "faculty") {
      return jsonResponse({ ok: false, error: "Student or Faculty login required." }, 401);
    }
    if (!auth.email) return jsonResponse({ ok: false, error: "Individual login required for offline sync." }, 401);
    if (!isD1Enabled(env)) return jsonResponse({ ok: false, error: "D1 required for offline sync." }, 503);
    try {
      await ensureGeoTables(env);
      const body = await request.json();
      const events = Array.isArray(body.events) ? body.events.slice(0, 25) : [];
      if (!events.length) return jsonResponse({ ok: true, synced: 0, results: [] });

      const userEmail = auth.email.toLowerCase();
      let userName = "";
      let userDonor = "";
      let allowedBatches = [];
      if (auth.role === "student") {
        const stu = await env.DB.prepare("SELECT name, batch, donor FROM students WHERE LOWER(email) = ? LIMIT 1").bind(userEmail).first();
        if (stu) {
          userName = stu.name || "Student";
          userDonor = stu.donor || "";
          if (stu.batch) allowedBatches.push(String(stu.batch).trim());
        }
      } else {
        const isGeneric = userEmail === "faculty@quantumlearnings.in";
        const allBatches = await getBatchRowsHybrid(env, studentSheetId);
        allowedBatches = allBatches.filter((b) => isGeneric || String(b.faculty_email || "").toLowerCase() === userEmail).map((b) => b.name);
        const fac = !isGeneric ? await env.DB.prepare("SELECT name, donors FROM faculty WHERE LOWER(email) = ? LIMIT 1").bind(userEmail).first() : null;
        userName = fac?.name || "Faculty Member";
        userDonor = fac?.donors || "";
      }

      const nowMs = Date.now();
      const MAX_AGE_MS = 24 * 60 * 60 * 1000;
      const MAX_FUTURE_MS = 5 * 60 * 1000;
      const results = [];
      const toMirror = [];
      let synced = 0;

      for (const ev of events) {
        const eid = String(ev.client_event_id || "").trim();
        const batchReq = String(ev.batch_name || "").trim();
        const lat = Number(ev.lat);
        const lng = Number(ev.lng);
        const acc = Math.round(Number(ev.accuracy_m ?? 0));
        const capMs = Number(ev.captured_at_ms);

        if (!eid) { results.push({ id: eid, ok: false, status: "MISSING_ID" }); continue; }
        const dup = await env.DB.prepare("SELECT result_status FROM geo_offline_events WHERE client_event_id = ? LIMIT 1").bind(eid).first();
        if (dup) { results.push({ id: eid, ok: true, duplicate: true, status: dup.result_status }); continue; }

        if (!Number.isFinite(capMs) || capMs < nowMs - MAX_AGE_MS || capMs > nowMs + MAX_FUTURE_MS) {
          await env.DB.prepare("INSERT OR IGNORE INTO geo_offline_events (client_event_id, user_email, batch_name, captured_at_ms, processed_at, result_status) VALUES (?, ?, ?, ?, ?, 'CLOCK_REJECTED')")
            .bind(eid, userEmail, batchReq, Number.isFinite(capMs) ? capMs : 0, getIstParts(nowMs).fullStr).run();
          results.push({ id: eid, ok: false, status: "CLOCK_REJECTED", reason: "Event timestamp outside 24h / clock skew limit." });
          continue;
        }
        if (!Number.isFinite(lat) || !Number.isFinite(lng) || acc > MAX_GPS_ACCURACY_M) {
          await env.DB.prepare("INSERT OR IGNORE INTO geo_offline_events (client_event_id, user_email, batch_name, captured_at_ms, processed_at, result_status) VALUES (?, ?, ?, ?, ?, 'LOW_ACCURACY')")
            .bind(eid, userEmail, batchReq, capMs, getIstParts(nowMs).fullStr).run();
          results.push({ id: eid, ok: false, status: "LOW_ACCURACY" });
          continue;
        }
        const matchedBatch = allowedBatches.find((b) => b.toLowerCase() === batchReq.toLowerCase()) || allowedBatches[0] || "";
        const geoRow = matchedBatch
          ? await env.DB.prepare("SELECT * FROM batch_geofences WHERE LOWER(batch_name) = ? LIMIT 1").bind(matchedBatch.toLowerCase()).first()
          : null;
        if (!geoRow || Number(geoRow.geo_enabled) !== 1 || geoRow.lat === null || geoRow.lng === null) {
          results.push({ id: eid, ok: false, status: "GEO_DISABLED" });
          continue;
        }

        const capIst = getIstParts(capMs);
        const win = computeGeoWindow(geoRow, capIst);
        if (win.state !== "checkin" && win.state !== "checkout" && win.state !== "overlap") {
          await env.DB.prepare("INSERT OR IGNORE INTO geo_offline_events (client_event_id, user_email, batch_name, captured_at_ms, processed_at, result_status) VALUES (?, ?, ?, ?, ?, 'OUTSIDE_WINDOW')")
            .bind(eid, userEmail, geoRow.batch_name, capMs, getIstParts(nowMs).fullStr).run();
          results.push({ id: eid, ok: false, status: "OUTSIDE_WINDOW" });
          continue;
        }

        const distM = haversineMeters(lat, lng, Number(geoRow.lat), Number(geoRow.lng));
        if (distM > Number(geoRow.radius_m || 150)) {
          await env.DB.prepare("INSERT OR IGNORE INTO geo_offline_events (client_event_id, user_email, batch_name, captured_at_ms, processed_at, result_status) VALUES (?, ?, ?, ?, ?, 'OUTSIDE_RADIUS')")
            .bind(eid, userEmail, geoRow.batch_name, capMs, getIstParts(nowMs).fullStr).run();
          results.push({ id: eid, ok: false, status: "OUTSIDE_RADIUS", distance_m: distM });
          continue;
        }

        if (Number(geoRow.require_pin) === 1 && auth.role === "student") {
          const pinOk = await verifyClassroomPin(geoRow.batch_name, geoRow.pin_secret, ev.pin, capMs);
          if (!pinOk) {
            await env.DB.prepare("INSERT OR IGNORE INTO geo_offline_events (client_event_id, user_email, batch_name, captured_at_ms, processed_at, result_status) VALUES (?, ?, ?, ?, ?, 'PIN_INVALID')")
              .bind(eid, userEmail, geoRow.batch_name, capMs, getIstParts(nowMs).fullStr).run();
            results.push({ id: eid, ok: false, status: "PIN_INVALID" });
            continue;
          }
        }

        const canonicalBatch = geoRow.batch_name;
        const existing = await env.DB.prepare(
          "SELECT * FROM geo_attendance WHERE att_date = ? AND LOWER(batch_name) = ? AND LOWER(user_email) = ? LIMIT 1"
        ).bind(capIst.dateStr, canonicalBatch.toLowerCase(), userEmail).first();
        let slot = win.state === "overlap" ? (existing?.check_in_at ? "checkout" : "checkin") : win.state;

        const devCheck = await checkAndBindStudentDevice(env, {
          role: auth.role,
          userEmail,
          attDate: capIst.dateStr,
          batchName: canonicalBatch,
          slot,
          deviceId: ev.device_id,
          deviceLabel: ev.device_label || request.headers.get("User-Agent") || "",
          nowStr: getIstParts(nowMs).fullStr,
        });
        if (!devCheck.ok) {
          await env.DB.prepare("INSERT OR IGNORE INTO geo_offline_events (client_event_id, user_email, batch_name, captured_at_ms, processed_at, result_status) VALUES (?, ?, ?, ?, ?, ?)")
            .bind(eid, userEmail, canonicalBatch, capMs, getIstParts(nowMs).fullStr, devCheck.code).run();
          results.push({ id: eid, ok: false, status: devCheck.code, error: devCheck.error });
          continue;
        }

        const newInAt = slot === "checkin" && !existing?.check_in_at ? capIst.fullStr : (existing?.check_in_at || null);
        const newInLat = slot === "checkin" && !existing?.check_in_at ? lat : (existing?.check_in_lat ?? null);
        const newInLng = slot === "checkin" && !existing?.check_in_at ? lng : (existing?.check_in_lng ?? null);
        const newInDist = slot === "checkin" && !existing?.check_in_at ? distM : (existing?.check_in_dist_m ?? null);
        const newInAcc = slot === "checkin" && !existing?.check_in_at ? acc : (existing?.check_in_acc_m ?? null);

        const newOutAt = slot === "checkout" && !existing?.check_out_at ? capIst.fullStr : (existing?.check_out_at || null);
        const newOutLat = slot === "checkout" && !existing?.check_out_at ? lat : (existing?.check_out_lat ?? null);
        const newOutLng = slot === "checkout" && !existing?.check_out_at ? lng : (existing?.check_out_lng ?? null);
        const newOutDist = slot === "checkout" && !existing?.check_out_at ? distM : (existing?.check_out_dist_m ?? null);
        const newOutAcc = slot === "checkout" && !existing?.check_out_at ? acc : (existing?.check_out_acc_m ?? null);

        const newStatus = computeGeoStatus(newInAt, newOutAt);
        const donorVal = geoRow.donor || userDonor || "";
        const procAt = getIstParts(nowMs).fullStr;

        await env.DB.batch([
          env.DB.prepare(
            `INSERT INTO geo_attendance
             (att_date, batch_name, donor, user_email, user_name, role, check_in_at, check_in_lat, check_in_lng, check_in_dist_m, check_in_acc_m,
              check_out_at, check_out_lat, check_out_lng, check_out_dist_m, check_out_acc_m, status, source, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'GPS-Offline', ?)
             ON CONFLICT(att_date, batch_name, user_email) DO UPDATE SET
               check_in_at = excluded.check_in_at, check_in_lat = excluded.check_in_lat, check_in_lng = excluded.check_in_lng,
               check_in_dist_m = excluded.check_in_dist_m, check_in_acc_m = excluded.check_in_acc_m,
               check_out_at = excluded.check_out_at, check_out_lat = excluded.check_out_lat, check_out_lng = excluded.check_out_lng,
               check_out_dist_m = excluded.check_out_dist_m, check_out_acc_m = excluded.check_out_acc_m,
               status = excluded.status, source = 'GPS-Offline', updated_at = excluded.updated_at`
          ).bind(
            capIst.dateStr, canonicalBatch, donorVal, userEmail, userName, auth.role,
            newInAt, newInLat, newInLng, newInDist, newInAcc,
            newOutAt, newOutLat, newOutLng, newOutDist, newOutAcc,
            newStatus, procAt
          ),
          env.DB.prepare(
            "INSERT OR IGNORE INTO geo_offline_events (client_event_id, user_email, batch_name, captured_at_ms, processed_at, result_status) VALUES (?, ?, ?, ?, ?, ?)"
          ).bind(eid, userEmail, canonicalBatch, capMs, procAt, newStatus),
        ]);

        toMirror.push([
          capIst.dateStr, canonicalBatch, donorVal, userEmail, userName, auth.role,
          newInAt || "", newInDist ?? "", newOutAt || "", newOutDist ?? "",
          newStatus, "GPS-Offline", procAt,
        ]);
        synced++;
        results.push({ id: eid, ok: true, slot, status: newStatus, distance_m: distM });
      }

      if (toMirror.length && env.GOOGLE_SERVICE_ACCOUNT_JSON) {
        bgMirror(
          context,
          (async () => {
            const accessToken = await getGoogleAccessToken(env);
            for (const r of toMirror) {
              await sheetsUpsertRow(studentSheetId, SHEET_TABS.geoAttendance, [0, 1, 3], [r[0], r[1], r[3]], r, accessToken);
            }
          })()
        );
      }

      return jsonResponse({ ok: true, synced, total: events.length, results });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }


  return null;
}
