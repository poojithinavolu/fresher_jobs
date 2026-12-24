import { SHEET_TABS, normalizePhone } from "./config.js";
import { getGoogleAccessToken, ensureSheetTab, sheetsGetValues } from "./sheets.js";

let _geoTablesReady = false;

async function ensureGeoTables(env) {
  if (!isD1Enabled(env) || _geoTablesReady) return;
  await env.DB.batch([
    env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS batch_geofences (
        batch_name TEXT PRIMARY KEY,
        batch_id TEXT,
        donor TEXT,
        geo_enabled INTEGER DEFAULT 0,
        location_label TEXT,
        lat REAL,
        lng REAL,
        radius_m INTEGER DEFAULT 150,
        class_start_time TEXT DEFAULT '10:00',
        class_end_time TEXT DEFAULT '17:00',
        window_min INTEGER DEFAULT 60,
        active_days TEXT DEFAULT 'Mon,Tue,Wed,Thu,Fri,Sat',
        sheet_url TEXT,
        require_pin INTEGER DEFAULT 0,
        pin_secret TEXT,
        updated_at TEXT
      )`
    ),
    env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS geo_offline_events (
        client_event_id TEXT PRIMARY KEY,
        user_email TEXT NOT NULL,
        batch_name TEXT NOT NULL,
        captured_at_ms INTEGER NOT NULL,
        processed_at TEXT NOT NULL,
        result_status TEXT
      )`
    ),
    env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS geo_attendance (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        att_date TEXT NOT NULL,
        batch_name TEXT NOT NULL,
        donor TEXT,
        user_email TEXT NOT NULL,
        user_name TEXT,
        role TEXT NOT NULL,
        check_in_at TEXT,
        check_in_lat REAL,
        check_in_lng REAL,
        check_in_dist_m INTEGER,
        check_in_acc_m INTEGER,
        check_out_at TEXT,
        check_out_lat REAL,
        check_out_lng REAL,
        check_out_dist_m INTEGER,
        check_out_acc_m INTEGER,
        status TEXT DEFAULT 'Absent',
        source TEXT DEFAULT 'GPS',
        updated_at TEXT,
        UNIQUE(att_date, batch_name, user_email)
      )`
    ),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_geo_att_batch_date ON geo_attendance(batch_name, att_date)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_geo_att_user ON geo_attendance(user_email, att_date)`),
    env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS student_devices (
        user_email TEXT PRIMARY KEY,
        bound_device_id TEXT NOT NULL,
        device_label TEXT,
        bound_at TEXT,
        last_seen_at TEXT
      )`
    ),
    env.DB.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS idx_student_devices_device ON student_devices(bound_device_id)`),
    env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS geo_device_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        att_date TEXT NOT NULL,
        batch_name TEXT NOT NULL,
        slot TEXT NOT NULL,
        device_id TEXT NOT NULL,
        user_email TEXT NOT NULL,
        event_type TEXT NOT NULL,
        reason TEXT,
        device_label TEXT,
        created_at TEXT
      )`
    ),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_geo_dev_check ON geo_device_logs(att_date, batch_name, slot, device_id)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_geo_dev_email ON geo_device_logs(user_email, att_date)`),
  ]);
  _geoTablesReady = true;
}

async function checkAndBindStudentDevice(env, { role, userEmail, attDate, batchName, slot, deviceId, deviceLabel, nowStr }) {
  if (role !== "student") return { ok: true };
  const cleanId = String(deviceId || "").trim();
  const cleanLabel = String(deviceLabel || "").trim().slice(0, 120);
  const email = String(userEmail || "").trim().toLowerCase();
  const batch = String(batchName || "").trim();

  if (cleanId.length < 12 || cleanId.length > 100 || !/^[a-zA-Z0-9._-]+$/.test(cleanId)) {
    return {
      ok: false,
      http: 400,
      code: "DEVICE_ID_MISSING",
      error: "Device verification token missing. Please refresh the app and try again.",
    };
  }

  const logAttempt = async (eventType, reason) => {
    try {
      await env.DB.prepare(
        `INSERT INTO geo_device_logs (att_date, batch_name, slot, device_id, user_email, event_type, reason, device_label, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(attDate, batch, slot, cleanId, email, eventType, reason, cleanLabel, nowStr).run();
    } catch {
      // non-fatal audit log
    }
  };

  // Rule A: 1 student per device per (date, batch, slot) window
  const sameWinOther = await env.DB.prepare(
    `SELECT user_email FROM geo_device_logs
     WHERE att_date = ? AND LOWER(batch_name) = ? AND slot = ? AND device_id = ?
       AND event_type = 'VERIFIED' AND LOWER(user_email) != ? LIMIT 1`
  ).bind(attDate, batch.toLowerCase(), slot, cleanId, email).first();
  if (sameWinOther) {
    const reason = `Device already used by ${sameWinOther.user_email} in this ${slot} window`;
    await logAttempt("BLOCKED_WINDOW_REUSE", reason);
    return {
      ok: false,
      http: 409,
      code: "DEVICE_ALREADY_USED",
      error: "This device has already been used to mark attendance for another student in this window.",
    };
  }

  // Rule B1: Permanent 1-to-1 binding — check student's bound device
  const stuBinding = await env.DB.prepare(
    "SELECT bound_device_id, device_label FROM student_devices WHERE LOWER(user_email) = ? LIMIT 1"
  ).bind(email).first();
  if (stuBinding && stuBinding.bound_device_id !== cleanId) {
    const reason = `Account bound to another device (${stuBinding.device_label || "previous phone"})`;
    await logAttempt("BLOCKED_MISMATCH", reason);
    return {
      ok: false,
      http: 403,
      code: "DEVICE_MISMATCH",
      error: "This account is registered to another phone/browser. If you changed devices, ask your Admin or Faculty to reset your device binding.",
    };
  }

  // Rule B2: Check if this device is already bound to a different student account
  const devBinding = await env.DB.prepare(
    "SELECT user_email FROM student_devices WHERE bound_device_id = ? LIMIT 1"
  ).bind(cleanId).first();
  if (devBinding && String(devBinding.user_email || "").toLowerCase() !== email) {
    const reason = `Device permanently bound to ${devBinding.user_email}`;
    await logAttempt("BLOCKED_SHARED_DEVICE", reason);
    return {
      ok: false,
      http: 403,
      code: "DEVICE_BOUND_OTHER",
      error: "This device is already registered to another student account. Each student must mark attendance from their own phone.",
    };
  }

  // Bind on first verified check-in (or update last_seen_at)
  try {
    if (!stuBinding) {
      await env.DB.prepare(
        `INSERT INTO student_devices (user_email, bound_device_id, device_label, bound_at, last_seen_at)
         VALUES (?, ?, ?, ?, ?)`
      ).bind(email, cleanId, cleanLabel, nowStr, nowStr).run();
    } else {
      await env.DB.prepare(
        `UPDATE student_devices SET last_seen_at = ?, device_label = COALESCE(NULLIF(?, ''), device_label) WHERE LOWER(user_email) = ?`
      ).bind(nowStr, cleanLabel, email).run();
    }
  } catch {
    // Handle rare concurrent unique-constraint race
    await logAttempt("BLOCKED_SHARED_DEVICE", "Concurrent device binding conflict");
    return {
      ok: false,
      http: 409,
      code: "DEVICE_BOUND_OTHER",
      error: "This device was just registered to another student account.",
    };
  }

  await logAttempt("VERIFIED", "Device verified & matched");
  return { ok: true, newly_bound: !stuBinding };
}

async function getGeoConfigMapFromD1(env) {
  await ensureGeoTables(env);
  const res = await env.DB.prepare("SELECT * FROM batch_geofences").all();
  const map = new Map();
  for (const r of res.results || []) {
    map.set(String(r.batch_name || "").trim().toLowerCase(), r);
  }
  return map;
}

async function getBatchRowsHybrid(env, studentSheetId) {
  if (isD1Enabled(env)) {
    const res = await env.DB.prepare("SELECT * FROM batches ORDER BY created_at DESC").all();
    const rows = res.results || [];
    if (rows.length) {
      return rows.map((r) => ({
        id: r.id || "",
        name: r.name || "",
        donor: r.donor || "",
        faculty_email: String(r.faculty_email || "").toLowerCase(),
        faculty_name: r.faculty_name || "",
        start_date: r.start_date || "",
        status: r.status || "Active",
        created_at: r.created_at || "",
      }));
    }
  }
  if (!env.GOOGLE_SERVICE_ACCOUNT_JSON) return [];
  const accessToken = await getGoogleAccessToken(env);
  await ensureSheetTab(studentSheetId, SHEET_TABS.batches, accessToken);
  const rows = await sheetsGetValues(studentSheetId, "Batches!A2:H", accessToken);
  return rows
    .filter((r) => r[1])
    .map((r) => ({
      id: r[0] || "",
      name: r[1] || "",
      donor: r[2] || "",
      faculty_email: String(r[3] || "").trim().toLowerCase(),
      faculty_name: r[4] || "",
      start_date: r[5] || "",
      status: r[6] || "Active",
      created_at: r[7] || "",
    }));
}


function isD1Enabled(env) {
  return Boolean(env.DB) && String(env.USE_D1 || "true").toLowerCase() !== "false";
}

function bgMirror(context, promise) {
  try {
    if (context && typeof context.waitUntil === "function") {
      context.waitUntil(promise.catch(() => {}));
    }
  } catch {
    // ignore outside worker context
  }
}


async function syncSheetsToD1(env, studentSheetId) {
  if (!isD1Enabled(env) || !env.GOOGLE_SERVICE_ACCOUNT_JSON) return { synced: false };
  const accessToken = await getGoogleAccessToken(env);
  await Promise.all([
    ensureSheetTab(studentSheetId, SHEET_TABS.batches, accessToken),
    ensureSheetTab(studentSheetId, SHEET_TABS.faculty, accessToken),
    ensureSheetTab(studentSheetId, SHEET_TABS.topics, accessToken),
    ensureSheetTab(studentSheetId, SHEET_TABS.assessments, accessToken),
    ensureSheetTab(studentSheetId, SHEET_TABS.results, accessToken),
    ensureSheetTab(studentSheetId, SHEET_TABS.applications, accessToken),
  ]);
  const [stuRows, facRows, batRows, topRows, asmRows, resRows, appRows, cfgRows] = await Promise.all([
    sheetsGetValues(studentSheetId, "Sheet1!A2:N", accessToken),
    sheetsGetValues(studentSheetId, "Faculty!A2:I", accessToken),
    sheetsGetValues(studentSheetId, "Batches!A2:H", accessToken),
    sheetsGetValues(studentSheetId, "Topics!A2:K", accessToken),
    sheetsGetValues(studentSheetId, "Assessments!A2:L", accessToken),
    sheetsGetValues(studentSheetId, "AssessmentResults!A2:M", accessToken),
    sheetsGetValues(studentSheetId, "StudentApplications!A2:K", accessToken),
    sheetsGetValues(studentSheetId, "PortalConfig!A2:B10", accessToken).catch(() => []),
  ]);

  const stmts = [];
  for (const r of stuRows) {
    const email = String(r[2] || "").trim().toLowerCase();
    if (!email) continue;
    stmts.push(
      env.DB.prepare(
        `INSERT OR REPLACE INTO students (email, registered_at, name, phone, password_hash, donor, college, skills, stream, graduation_year, experience_type, location, trainer, batch)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(email, r[0] || "", r[1] || "", normalizePhone(r[3]), r[4] || "", r[5] || "", r[6] || "", r[7] || "", r[8] || "", r[9] || "", r[10] || "", r[11] || "", r[12] || "", r[13] || "")
    );
  }
  for (const r of facRows) {
    const email = String(r[2] || "").trim().toLowerCase();
    if (!email) continue;
    stmts.push(
      env.DB.prepare(
        `INSERT OR REPLACE INTO faculty (email, id, name, password_hash, phone, subjects, donors, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(email, r[0] || "", r[1] || "", r[3] || "", r[4] || "", r[5] || "", r[6] || "", r[7] || "Active", r[8] || "")
    );
  }
  for (const r of batRows) {
    if (!r[0] || !r[1]) continue;
    stmts.push(
      env.DB.prepare(
        `INSERT OR REPLACE INTO batches (id, name, donor, faculty_email, faculty_name, start_date, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(r[0], r[1], r[2] || "", String(r[3] || "").toLowerCase(), r[4] || "", r[5] || "", r[6] || "Active", r[7] || "")
    );
  }
  for (const r of topRows) {
    if (!r[0] || !r[2]) continue;
    stmts.push(
      env.DB.prepare(
        `INSERT OR REPLACE INTO topics (id, subject, topic, donor, batch, faculty_email, faculty_name, status, covered_at, assessment_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(r[0], r[1] || "", r[2], r[3] || "", r[4] || "", String(r[5] || "").toLowerCase(), r[6] || "", r[7] || "Pending", r[8] || "", r[9] || "", r[10] || "")
    );
  }
  for (const r of asmRows) {
    if (!r[0]) continue;
    stmts.push(
      env.DB.prepare(
        `INSERT OR REPLACE INTO assessments (id, topic_id, subject, topic, donor, batch, faculty_email, faculty_name, title, questions_json, created_at, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(r[0], r[1] || "", r[2] || "", r[3] || "", r[4] || "", r[5] || "", String(r[6] || "").toLowerCase(), r[7] || "", r[8] || "", r[9] || "[]", r[10] || "", r[11] || "Active")
    );
  }
  for (const r of cfgRows) {
    const k = String(r[0] || "").trim().toLowerCase();
    if (k) {
      stmts.push(env.DB.prepare(`INSERT OR REPLACE INTO portal_config (key, value_csv) VALUES (?, ?)`).bind(k, r[1] || ""));
    }
  }
  await env.DB.batch([
    env.DB.prepare("DELETE FROM assessment_results"),
    env.DB.prepare("DELETE FROM student_applications"),
  ]);
  for (const r of resRows) {
    if (!r[1] || !r[5]) continue;
    stmts.push(
      env.DB.prepare(
        `INSERT INTO assessment_results (submitted_at, assessment_id, assessment_type, title, topic_or_company, student_email, student_name, batch, donor, score, total, percentage, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(r[0] || "", r[1], r[2] || "", r[3] || "", r[4] || "", String(r[5]).toLowerCase(), r[6] || "", r[7] || "", r[8] || "", Number(r[9] || 0), Number(r[10] || 0), Number(r[11] || 0), r[12] || "Completed")
    );
  }
  for (const r of appRows) {
    if (!r[1]) continue;
    stmts.push(
      env.DB.prepare(
        `INSERT INTO student_applications (applied_at, student_email, student_name, batch, donor, job_title, company, apply_url, proof_url, assessment_score, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(r[0] || "", String(r[1]).toLowerCase(), r[2] || "", r[3] || "", r[4] || "", r[5] || "", r[6] || "", r[7] || "", r[8] || "", r[9] || "", r[10] || "Applied")
    );
  }
  // Batch in chunks of 50
  for (let i = 0; i < stmts.length; i += 50) {
    await env.DB.batch(stmts.slice(i, i + 50));
  }
  return {
    synced: true,
    counts: { students: stuRows.length, faculty: facRows.length, batches: batRows.length, topics: topRows.length, assessments: asmRows.length, results: resRows.length, applications: appRows.length },
  };
}



export {
  isD1Enabled,
  bgMirror,
  ensureGeoTables,
  checkAndBindStudentDevice,
  getGeoConfigMapFromD1,
  getBatchRowsHybrid,
  syncSheetsToD1,
};
