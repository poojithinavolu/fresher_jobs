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


export async function handleAdminGeofence(context, url, path, cfg) {
  const { request, env } = context;
  const { owner, repo, workflow, studentSheetId } = cfg;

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

      const curCfg = await env.DB.prepare("SELECT batch_name, pin_secret FROM batch_geofences WHERE LOWER(batch_name) = ? LIMIT 1")
        .bind(batchName.toLowerCase()).first();
      const canonicalBatchName = curCfg?.batch_name || batchName;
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
        canonicalBatchName, batchId, donor, geoEnabled, locationLabel,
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

  return null;
}
