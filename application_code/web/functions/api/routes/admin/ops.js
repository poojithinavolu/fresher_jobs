import {
  SHEET_TABS,
  DEFAULT_ACTIVE_DAYS,
  getIstParts,
  getIstWeekKey,
  istDateOffsetStr,
  normalizeCityLabel,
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


export async function handleAdminOps(context, url, path, cfg) {
  const { request, env } = context;
  const { owner, repo, workflow, studentSheetId } = cfg;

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
      const sentRecipients = [];
      const sendErrors = [];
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
        if ((r.sent || 0) > 0) {
          totalSent += r.sent;
          sentRecipients.push(...stuList);
        } else if (r.reason || (r.errors && r.errors.length)) {
          sendErrors.push(`Students: ${r.reason || r.errors.join("; ")}`);
        }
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
        if ((r.sent || 0) > 0) {
          totalSent += r.sent;
          sentRecipients.push(...facList);
        } else if (r.reason || (r.errors && r.errors.length)) {
          sendErrors.push(`Faculty: ${r.reason || r.errors.join("; ")}`);
        }
      }

      if (sentRecipients.length) {
        const logStmts = sentRecipients.map((c) =>
          env.DB.prepare(
            "INSERT INTO inactivity_alert_logs (sent_at, sent_date, recipient_email, role, days_inactive, batch_name, sent_by) VALUES (?, ?, ?, ?, ?, ?, ?)"
          ).bind(ist.fullStr, ist.dateStr, c.email.toLowerCase(), c.role, c.days, c.batch, auth.email || "admin")
        );
        for (let i = 0; i < logStmts.length; i += 50) await env.DB.batch(logStmts.slice(i, i + 50));
      }

      if (!totalSent && sendErrors.length) {
        return jsonResponse({ ok: false, sent: 0, error: `Email delivery failed — ${sendErrors.join(" | ")}` }, 502);
      }

      return jsonResponse({
        ok: true,
        sent: totalSent,
        logged: sentRecipients.length,
        message: `Sent inactivity alert emails to ${totalSent} user(s)${sendErrors.length ? ` (partial issue: ${sendErrors.join(" | ")})` : ""}.`,
      });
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
      const escEmailHtml = (v) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
      const safeBatch = escEmailHtml(batchName);
      const safeWeek = escEmailHtml(weekKey || "All Weeks");
      const sugHtml = summary.suggestions.length
        ? `<ul>${summary.suggestions.map((s) => `<li>${escEmailHtml(s.text)} <em style="color:#64748b;">(${escEmailHtml(s.week_key)})</em></li>`).join("")}</ul>`
        : "<p><em>No written suggestions submitted.</em></p>";

      const emailRes = await sendBrevoEmail(
        env,
        [{ email: facEmail, name: bat?.faculty_name || "Faculty" }],
        `Consolidated Anonymous Feedback: ${batchName}${weekKey ? ` (${weekKey})` : ""}`,
        `<div style="font-family:Arial,sans-serif;max-width:640px;margin:auto;padding:20px;border:1px solid #e2e8f0;border-radius:10px;">
          <h2 style="color:#1e1b4b;margin-top:0;">Anonymous Weekly Feedback Summary</h2>
          <p><strong>Batch:</strong> ${safeBatch} &nbsp;|&nbsp; <strong>Period:</strong> ${safeWeek} &nbsp;|&nbsp; <strong>Responses:</strong> ${summary.count}</p>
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
      if (!emailRes.sent) {
        const reason = emailRes.reason || (emailRes.errors && emailRes.errors.join("; ")) || "Email delivery failed.";
        return jsonResponse({ ok: false, sent: 0, error: `Could not send feedback report: ${reason}` }, 502);
      }
      return jsonResponse({ ok: true, sent: emailRes.sent, email: facEmail, message: `Consolidated anonymous feedback emailed to ${facEmail}.` });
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
      const coveredBatchesCount = allBatches.filter((b) => uploadedSet.has(String(b.name || "").toLowerCase())).length;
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
          uploaded_batches: coveredBatchesCount,
          missing_batches: missingBatches.length,
          total_photos: photos.length,
        },
      });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }

  // =========================================================================
  // ADMIN ATTENDANCE SNAPSHOT (Batch-wise + City-wise, Today/7d/15d/30d/All)
  // =========================================================================
  if (path === "/api/admin/attendance-snapshot" && request.method === "GET") {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "admin") return jsonResponse({ ok: false, error: "Admin access required" }, 401);
    if (!isD1Enabled(env)) return jsonResponse({ ok: false, error: "Cloudflare D1 is required." }, 503);
    try {
      await ensureGeoTables(env);
      const todayStr = getIstParts().dateStr;
      const rangeParam = String(url.searchParams.get("range") || "7").trim().toLowerCase();
      const cityFilter = normalizeCityLabel(url.searchParams.get("city") || "");
      let startDate = "";
      let rangeLabel = "All Time";
      if (rangeParam === "today" || rangeParam === "1") {
        startDate = todayStr;
        rangeLabel = `Today (${todayStr})`;
      } else if (rangeParam === "7" || rangeParam === "week") {
        startDate = istDateOffsetStr(6, todayStr);
        rangeLabel = "Last 7 Days (Weekly)";
      } else if (rangeParam === "15") {
        startDate = istDateOffsetStr(14, todayStr);
        rangeLabel = "Last 15 Days";
      } else if (rangeParam === "30" || rangeParam === "month") {
        startDate = istDateOffsetStr(29, todayStr);
        rangeLabel = "Last 30 Days (1 Month)";
      }

      const [batRes, stuRes, geoCfgRes, geoAttRes, manAttRes] = await Promise.all([
        env.DB.prepare("SELECT name, donor, faculty_name, faculty_email FROM batches WHERE name IS NOT NULL AND TRIM(name) != '' ORDER BY name ASC").all(),
        env.DB.prepare("SELECT email, name, batch, donor, location FROM students WHERE email IS NOT NULL AND TRIM(email) != ''").all(),
        env.DB.prepare("SELECT batch_name, location_label FROM batch_geofences").all().catch(() => ({ results: [] })),
        (startDate
          ? env.DB.prepare("SELECT att_date, batch_name, user_email, status FROM geo_attendance WHERE LOWER(COALESCE(role,'student')) = 'student' AND att_date >= ? AND att_date <= ?").bind(startDate, todayStr).all()
          : env.DB.prepare("SELECT att_date, batch_name, user_email, status FROM geo_attendance WHERE LOWER(COALESCE(role,'student')) = 'student'").all()
        ).catch(() => ({ results: [] })),
        (startDate
          ? env.DB.prepare("SELECT att_date, batch, student_email, status FROM attendance WHERE att_date >= ? AND att_date <= ?").bind(startDate, todayStr).all()
          : env.DB.prepare("SELECT att_date, batch, student_email, status FROM attendance").all()
        ).catch(() => ({ results: [] })),
      ]);

      const geoLabelMap = new Map();
      for (const g of geoCfgRes.results || []) {
        const k = String(g.batch_name || "").trim().toLowerCase();
        if (k) geoLabelMap.set(k, normalizeCityLabel(g.location_label));
      }

      // Deduplicate attendance records: geo_attendance takes precedence over manual attendance log
      const attMap = new Map();
      for (const r of geoAttRes.results || []) {
        const d = String(r.att_date || "").trim();
        const b = String(r.batch_name || "").trim().toLowerCase();
        const e = String(r.user_email || "").trim().toLowerCase();
        if (!d || !b || !e) continue;
        attMap.set(`${d}|${b}|${e}`, { date: d, batch_key: b, email: e, status: String(r.status || "Absent").trim() });
      }
      for (const r of manAttRes.results || []) {
        const d = String(r.att_date || "").trim();
        const b = String(r.batch || "").trim().toLowerCase();
        const e = String(r.student_email || "").trim().toLowerCase();
        const key = `${d}|${b}|${e}`;
        if (!d || !b || !e || attMap.has(key)) continue;
        attMap.set(key, { date: d, batch_key: b, email: e, status: String(r.status || "Absent").trim() });
      }

      const stuByEmail = new Map();
      const stuByBatch = new Map();
      for (const s of stuRes.results || []) {
        const email = String(s.email || "").trim().toLowerCase();
        const bKey = String(s.batch || "").trim().toLowerCase();
        const city = normalizeCityLabel(s.location) || geoLabelMap.get(bKey) || "Unspecified";
        const entry = { email, batch_key: bKey, batch: s.batch || "", city };
        if (email) stuByEmail.set(email, entry);
        if (bKey) {
          if (!stuByBatch.has(bKey)) stuByBatch.set(bKey, []);
          stuByBatch.get(bKey).push(entry);
        }
      }

      // City-wise aggregate (unfiltered by cityFilter so all city chips always show)
      const cityStatsMap = new Map();
      const ensureCity = (cName) => {
        const k = cName || "Unspecified";
        if (!cityStatsMap.has(k)) {
          cityStatsMap.set(k, { city: k, students: 0, present: 0, half_day: 0, absent: 0, marked_records: 0, dates: new Set() });
        }
        return cityStatsMap.get(k);
      };
      for (const s of stuByEmail.values()) {
        if (!s.batch_key) continue;
        ensureCity(s.city).students++;
      }
      const allAttRecords = [...attMap.values()];
      for (const rec of allAttRecords) {
        const stu = stuByEmail.get(rec.email);
        const cName = stu ? stu.city : (geoLabelMap.get(rec.batch_key) || "Unspecified");
        const cs = ensureCity(cName);
        cs.marked_records++;
        cs.dates.add(rec.date);
        const stLow = rec.status.toLowerCase();
        if (stLow === "present") cs.present++;
        else if (stLow.includes("half")) cs.half_day++;
        else cs.absent++;
      }
      const cities = [...cityStatsMap.values()]
        .map((c) => {
          const daysTracked = c.dates.size;
          const expected = c.students * Math.max(1, daysTracked);
          const notMarked = Math.max(0, expected - c.marked_records);
          const rate = c.marked_records > 0 ? Math.round(((c.present + c.half_day * 0.5) / c.marked_records) * 100) : 0;
          return {
            city: c.city,
            students: c.students,
            present: c.present,
            half_day: c.half_day,
            absent: c.absent,
            not_marked: notMarked,
            marked_records: c.marked_records,
            days_tracked: daysTracked,
            attendance_rate_pct: rate,
          };
        })
        .filter((c) => c.students > 0 || c.marked_records > 0)
        .sort((a, b) => (b.marked_records - a.marked_records) || (b.students - a.students) || a.city.localeCompare(b.city));

      // Batch-wise breakdown (respects cityFilter)
      const batchStats = [];
      let overallPresent = 0;
      let overallHalf = 0;
      let overallAbsent = 0;
      let overallNotMarked = 0;
      let overallStudents = 0;
      let overallMarked = 0;
      const overallDates = new Set();

      const seenBatchKeys = new Set();
      const batchList = [];
      for (const b of batRes.results || []) {
        const bName = String(b.name || "").trim();
        const bKey = bName.toLowerCase();
        if (!bKey || seenBatchKeys.has(bKey)) continue;
        seenBatchKeys.add(bKey);
        batchList.push({ name: bName, donor: b.donor || "", faculty_name: b.faculty_name || b.faculty_email || "" });
      }
      // Also include any batch appearing in students or attendance logs (so no student/log is ever dropped!)
      for (const s of stuRes.results || []) {
        const bName = String(s.batch || "").trim();
        const bKey = bName.toLowerCase();
        if (!bKey || seenBatchKeys.has(bKey)) continue;
        seenBatchKeys.add(bKey);
        batchList.push({ name: bName, donor: s.donor || "", faculty_name: "" });
      }
      for (const rec of allAttRecords) {
        const bKey = rec.batch_key;
        if (!bKey || seenBatchKeys.has(bKey)) continue;
        seenBatchKeys.add(bKey);
        batchList.push({ name: bKey.toUpperCase(), donor: "", faculty_name: "" });
      }
      for (const b of batchList) {
        const bName = String(b.name || "").trim();
        const bKey = bName.toLowerCase();
        if (!bKey) continue;

        const allBatchStudents = stuByBatch.get(bKey) || [];
        const batchCityCounts = new Map();
        for (const s of allBatchStudents) {
          batchCityCounts.set(s.city, (batchCityCounts.get(s.city) || 0) + 1);
        }
        const geoCity = geoLabelMap.get(bKey) || "";
        const topStuCity = [...batchCityCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || "";
        const displayCity = geoCity || (batchCityCounts.size === 1 ? topStuCity : (batchCityCounts.size > 1 ? "Multi-City" : "Unspecified"));

        const matchingStudents = cityFilter
          ? allBatchStudents.filter((s) => s.city.toLowerCase() === cityFilter.toLowerCase())
          : allBatchStudents;
        const matchingBatchRecords = allAttRecords.filter((rec) => {
          if (rec.batch_key !== bKey) return false;
          if (!cityFilter) return true;
          const stu = stuByEmail.get(rec.email);
          const recCity = stu ? stu.city : (geoCity || "Unspecified");
          return recCity.toLowerCase() === cityFilter.toLowerCase();
        });

        if (cityFilter && matchingStudents.length === 0 && matchingBatchRecords.length === 0 && geoCity.toLowerCase() !== cityFilter.toLowerCase()) {
          continue;
        }

        let present = 0;
        let halfDay = 0;
        let absent = 0;
        const dates = new Set();
        for (const rec of matchingBatchRecords) {
          dates.add(rec.date);
          overallDates.add(rec.date);
          const stLow = rec.status.toLowerCase();
          if (stLow === "present") present++;
          else if (stLow.includes("half")) halfDay++;
          else absent++;
        }
        const totalStudents = matchingStudents.length;
        const markedRecords = present + halfDay + absent;
        const daysTracked = dates.size;
        const expected = totalStudents * Math.max(1, daysTracked);
        const notMarked = Math.max(0, expected - markedRecords);
        const rate = markedRecords > 0 ? Math.round(((present + halfDay * 0.5) / markedRecords) * 100) : 0;

        overallPresent += present;
        overallHalf += halfDay;
        overallAbsent += absent;
        overallNotMarked += notMarked;
        overallStudents += totalStudents;
        overallMarked += markedRecords;

        batchStats.push({
          batch_name: bName,
          donor: b.donor || "",
          faculty_name: b.faculty_name || b.faculty_email || "",
          city: cityFilter || displayCity,
          city_list: [...batchCityCounts.keys()].sort(),
          total_students: totalStudents,
          marked_records: markedRecords,
          days_tracked: daysTracked,
          present,
          half_day: halfDay,
          absent,
          not_marked: notMarked,
          attendance_rate_pct: rate,
          has_data: markedRecords > 0,
        });
      }

      batchStats.sort((a, b) => (Number(b.has_data) - Number(a.has_data)) || (b.total_students - a.total_students) || a.batch_name.localeCompare(b.batch_name));

      const overallRate = overallMarked > 0 ? Math.round(((overallPresent + overallHalf * 0.5) / overallMarked) * 100) : 0;
      return jsonResponse({
        ok: true,
        range: rangeParam,
        range_label: rangeLabel,
        city_filter: cityFilter,
        start_date: startDate,
        end_date: todayStr,
        overall: {
          present: overallPresent,
          half_day: overallHalf,
          absent: overallAbsent,
          not_marked: overallNotMarked,
          total_students: overallStudents,
          marked_records: overallMarked,
          days_tracked: overallDates.size,
          attendance_rate_pct: overallRate,
        },
        cities,
        batches: batchStats,
      });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }

  return null;
}
