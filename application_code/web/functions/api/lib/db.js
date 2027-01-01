import { SHEET_TABS, normalizePhone, getIstParts } from "./config.js";
import { getGoogleAccessToken, ensureSheetTab, sheetsGetValues } from "./sheets.js";

let _geoTablesReady = false;

async function ensureGeoTables(env) {
  if (!isD1Enabled(env) || _geoTablesReady) return;
  try {
    // Fast single-read probe: skip 22-statement DDL batch on already-migrated DBs (saves ~100-250ms per cold isolate)
    await env.DB.batch([
      env.DB.prepare("SELECT 1 FROM batch_geofences LIMIT 1"),
      env.DB.prepare("SELECT 1 FROM curriculum_subtopics LIMIT 1"),
      env.DB.prepare("SELECT 1 FROM weekly_feedback LIMIT 1"),
      env.DB.prepare("SELECT 1 FROM admin_users LIMIT 1"),
      env.DB.prepare("SELECT 1 FROM batch_daily_photos LIMIT 1"),
      env.DB.prepare("SELECT 1 FROM student_job_funnel LIMIT 1"),
      env.DB.prepare("SELECT 1 FROM class_notes LIMIT 1"),
      env.DB.prepare("SELECT 1 FROM custom_assessments LIMIT 1"),
      env.DB.prepare("SELECT 1 FROM custom_assessment_submissions LIMIT 1"),
    ]);
    _geoTablesReady = true;
    return;
  } catch {
    // Table missing on fresh DB — run full idempotent schema bootstrap below
  }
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
    env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS admin_users (
        email TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        admin_tier TEXT NOT NULL DEFAULT 'sub',
        status TEXT DEFAULT 'Active',
        created_at TEXT
      )`
    ),
    env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS user_activity_logs (
        act_date TEXT NOT NULL,
        user_email TEXT NOT NULL,
        user_name TEXT,
        role TEXT NOT NULL,
        batch_name TEXT,
        donor TEXT,
        hit_count INTEGER DEFAULT 1,
        first_seen_at TEXT,
        last_seen_at TEXT,
        PRIMARY KEY (act_date, user_email)
      )`
    ),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_activity_date_role ON user_activity_logs(act_date, role)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_activity_batch ON user_activity_logs(act_date, batch_name)`),
    env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS inactivity_alert_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sent_at TEXT NOT NULL,
        sent_date TEXT NOT NULL,
        recipient_email TEXT NOT NULL,
        role TEXT NOT NULL,
        days_inactive INTEGER,
        batch_name TEXT,
        sent_by TEXT
      )`
    ),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_inact_alert_date ON inactivity_alert_logs(sent_date, recipient_email)`),
    env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS weekly_feedback_submissions (
        week_key TEXT NOT NULL,
        submission_hash TEXT NOT NULL,
        submitted_at TEXT NOT NULL,
        PRIMARY KEY (week_key, submission_hash)
      )`
    ),
    env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS weekly_feedback (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        week_key TEXT NOT NULL,
        batch_name TEXT NOT NULL,
        donor TEXT,
        faculty_email TEXT,
        faculty_name TEXT,
        q_concepts INTEGER NOT NULL,
        q_explanation INTEGER NOT NULL,
        q_practicals INTEGER NOT NULL,
        q_doubts INTEGER NOT NULL,
        q_theory_pct INTEGER NOT NULL,
        q_interview_qns INTEGER NOT NULL,
        q_on_time INTEGER NOT NULL,
        suggestions TEXT,
        submitted_at TEXT NOT NULL
      )`
    ),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_wf_batch_week ON weekly_feedback(batch_name, week_key)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_wf_faculty_week ON weekly_feedback(faculty_email, week_key)`),
    env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS curriculum_subtopics (
        id TEXT PRIMARY KEY,
        batch_name TEXT NOT NULL,
        donor TEXT,
        course_name TEXT NOT NULL,
        main_topic TEXT NOT NULL,
        subtopic_name TEXT NOT NULL,
        faculty_email TEXT,
        faculty_name TEXT,
        status TEXT DEFAULT 'Pending',
        completion_pct TEXT,
        covered_at TEXT,
        assessment_id TEXT,
        source_row INTEGER,
        created_at TEXT
      )`
    ),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_curr_batch ON curriculum_subtopics(batch_name)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_curr_faculty ON curriculum_subtopics(faculty_email)`),
    env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS batch_daily_photos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        att_date TEXT NOT NULL,
        batch_name TEXT NOT NULL,
        donor TEXT,
        faculty_email TEXT NOT NULL,
        faculty_name TEXT,
        session_slot TEXT DEFAULT 'Full Day',
        note TEXT,
        file_id TEXT,
        file_url TEXT NOT NULL,
        folder_url TEXT,
        lat REAL,
        lng REAL,
        dist_m INTEGER,
        inside_geofence INTEGER,
        present_count INTEGER DEFAULT 0,
        total_count INTEGER DEFAULT 0,
        uploaded_at TEXT NOT NULL
      )`
    ),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_bdp_date_batch ON batch_daily_photos(att_date, batch_name)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_bdp_donor_date ON batch_daily_photos(donor, att_date)`),
    env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS student_job_funnel (
        student_email TEXT NOT NULL,
        job_key TEXT NOT NULL,
        job_title TEXT,
        company TEXT,
        apply_url TEXT,
        stage TEXT NOT NULL DEFAULT 'Viewed',
        stage_rank INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (student_email, job_key)
      )`
    ),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_funnel_stu ON student_job_funnel(student_email)`),
    env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS class_notes (
        id TEXT PRIMARY KEY,
        topic_ref_id TEXT,
        source_type TEXT DEFAULT 'curriculum',
        att_date TEXT NOT NULL,
        batch_name TEXT NOT NULL,
        donor TEXT,
        course_name TEXT,
        topic_title TEXT NOT NULL,
        faculty_email TEXT,
        faculty_name TEXT,
        transcript_chars INTEGER DEFAULT 0,
        transcript_words INTEGER DEFAULT 0,
        notes_markdown TEXT,
        llm_model TEXT,
        llm_provider TEXT,
        file_id TEXT,
        file_url TEXT,
        folder_url TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`
    ),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_class_notes_batch_date ON class_notes(batch_name, att_date)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_class_notes_topic_ref ON class_notes(topic_ref_id)`),
    env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS custom_assessments (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        description TEXT NOT NULL,
        course_name TEXT,
        batch_name TEXT NOT NULL,
        donor TEXT,
        due_date TEXT,
        max_score INTEGER DEFAULT 100,
        faculty_email TEXT,
        faculty_name TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`
    ),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_custom_asm_batch ON custom_assessments(batch_name)`),
    env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS custom_assessment_submissions (
        id TEXT PRIMARY KEY,
        assessment_id TEXT NOT NULL,
        student_email TEXT NOT NULL,
        student_name TEXT,
        batch_name TEXT,
        file_name TEXT,
        mime_type TEXT,
        file_size INTEGER DEFAULT 0,
        file_id TEXT,
        file_url TEXT,
        external_url TEXT,
        student_note TEXT,
        status TEXT DEFAULT 'Submitted',
        score REAL,
        max_score INTEGER DEFAULT 100,
        faculty_feedback TEXT,
        reviewed_by TEXT,
        reviewed_at TEXT,
        submitted_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(assessment_id, student_email)
      )`
    ),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_cas_asm ON custom_assessment_submissions(assessment_id)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_cas_stu ON custom_assessment_submissions(student_email)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_students_batch ON students(batch)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_assessments_batch ON assessments(batch)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_asm_res_stu ON assessment_results(student_email)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_asm_res_asm ON assessment_results(assessment_id)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_curr_sub_batch ON curriculum_subtopics(batch_name)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_topics_batch ON topics(batch)`),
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



async function recordUserActivity(env, { email, name, role, batchName, donor }) {
  if (!isD1Enabled(env) || !email) return;
  const cleanEmail = String(email).trim().toLowerCase();
  if (cleanEmail === "faculty@quantumlearnings.in" || cleanEmail.startsWith("admin@")) return;
  await ensureGeoTables(env);
  const ist = getIstParts();
  await env.DB.prepare(
    `INSERT INTO user_activity_logs (act_date, user_email, user_name, role, batch_name, donor, hit_count, first_seen_at, last_seen_at)
     VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
     ON CONFLICT(act_date, user_email) DO UPDATE SET
       user_name = COALESCE(NULLIF(excluded.user_name, ''), user_activity_logs.user_name),
       batch_name = COALESCE(NULLIF(excluded.batch_name, ''), user_activity_logs.batch_name),
       donor = COALESCE(NULLIF(excluded.donor, ''), user_activity_logs.donor),
       hit_count = user_activity_logs.hit_count + 1,
       last_seen_at = excluded.last_seen_at`
  ).bind(ist.dateStr, cleanEmail, String(name || ""), String(role || "student"), String(batchName || ""), String(donor || ""), ist.fullStr, ist.fullStr).run();
}

export {
  isD1Enabled,
  bgMirror,
  ensureGeoTables,
  checkAndBindStudentDevice,
  getGeoConfigMapFromD1,
  getBatchRowsHybrid,
  syncSheetsToD1,
  recordUserActivity,
};
