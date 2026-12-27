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
  recordUserActivity,
} from "../lib/db.js";

export async function handlePublicAuthRoutes(context, url, path, cfg) {
  const { request, env } = context;
  const { owner, repo, workflow, studentSheetId } = cfg;

  if (path === "/api/health" && request.method === "GET") {
    return jsonResponse({
      ok: true,
      service: "fresher-jobs-portal",
      configured: Boolean(env.GITHUB_PAT && env.HR_PASSCODE),
      student_enabled: Boolean(env.STUDENT_PASSCODE || env.GOOGLE_SERVICE_ACCOUNT_JSON || env.DB),
      sheets_configured: Boolean(env.GOOGLE_SERVICE_ACCOUNT_JSON),
      d1_enabled: isD1Enabled(env),
    });
  }

  // Dynamic dropdown options for Student Registration (and editable by HR)
  if (path === "/api/student-config" && request.method === "GET") {
    try {
      if (isD1Enabled(env)) {
        const [res, batRes] = await Promise.all([
          env.DB.prepare("SELECT key, value_csv FROM portal_config").all(),
          env.DB.prepare("SELECT name, donor, faculty_name FROM batches ORDER BY name ASC").all().catch(() => ({ results: [] })),
        ]);
        const cfg = { ...DEFAULT_CONFIG };
        if (res.results && res.results.length > 0) {
          for (const row of res.results) {
            const vals = String(row.value_csv || "").split(",").map((s) => s.trim()).filter(Boolean);
            if (row.key && vals.length > 0) cfg[row.key] = vals;
          }
        }
        const batches = (batRes.results || []).map((b) => ({ name: b.name, donor: b.donor || "", faculty_name: b.faculty_name || "" }));
        return new Response(JSON.stringify({ ok: true, ...cfg, batches }), {
          headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=180, stale-while-revalidate=600" },
        });
      }
      if (!env.GOOGLE_SERVICE_ACCOUNT_JSON) {
        return jsonResponse({ ok: true, ...DEFAULT_CONFIG });
      }
      const token = await getGoogleAccessToken(env);
      const rows = await sheetsGetValues(studentSheetId, "PortalConfig!A2:B10", token);
      const cfg = { ...DEFAULT_CONFIG };
      for (const r of rows) {
        const key = String(r[0] || "").trim().toLowerCase();
        const vals = String(r[1] || "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        if (key && vals.length > 0) cfg[key] = vals;
      }
      return jsonResponse({ ok: true, ...cfg });
    } catch {
      return jsonResponse({ ok: true, ...DEFAULT_CONFIG });
    }
  }

  if (path === "/api/student-config" && request.method === "POST") {
    const role = await resolveRole(request, env);
    if (role !== "hr" && role !== "admin") {
      return jsonResponse({ ok: false, error: "Unauthorized (HR or Admin access required)" }, 401);
    }
    let body = {};
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ ok: false, error: "Invalid JSON body" }, 400);
    }
    const projects = Array.isArray(body.projects)
      ? body.projects.map((s) => String(s).trim()).filter(Boolean)
      : String(body.projects || "").split(",").map((s) => s.trim()).filter(Boolean);
    if (projects.length === 0) {
      return jsonResponse({ ok: false, error: "At least one Project option is required." }, 400);
    }
    const years = Array.isArray(body.graduation_years)
      ? body.graduation_years.map((s) => String(s).trim()).filter(Boolean)
      : DEFAULT_CONFIG.graduation_years;

    try {
      if (isD1Enabled(env)) {
        await env.DB.batch([
          env.DB.prepare("INSERT OR REPLACE INTO portal_config (key, value_csv) VALUES ('projects', ?)").bind(projects.join(", ")),
          env.DB.prepare("INSERT OR REPLACE INTO portal_config (key, value_csv) VALUES ('graduation_years', ?)").bind(years.join(", ")),
          env.DB.prepare("INSERT OR REPLACE INTO portal_config (key, value_csv) VALUES ('experience_types', 'Fresher, Experienced')"),
        ]);
      }
      if (env.GOOGLE_SERVICE_ACCOUNT_JSON) {
        const mirror = (async () => {
          const token = await getGoogleAccessToken(env);
          await sheetsUpdateValues(
            studentSheetId,
            "PortalConfig!A1:B4",
            [
              ["Key", "Values (comma-separated)"],
              ["projects", projects.join(", ")],
              ["graduation_years", years.join(", ")],
              ["experience_types", "Fresher, Experienced"],
            ],
            token
          );
        })();
        if (isD1Enabled(env)) bgMirror(context, mirror);
        else await mirror;
      }
      return jsonResponse({ ok: true, projects, graduation_years: years });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }

  if (path === "/api/student-register" && request.method === "POST") {
    let body = {};
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ ok: false, error: "Invalid JSON body" }, 400);
    }

    const fields = {
      name: String(body.name || "").trim(),
      email: String(body.email || "").trim().toLowerCase(),
      phone: String(body.phone || "").trim(),
      password: String(body.password || ""),
      project: String(body.project || "").trim(),
      college: String(body.college || "").trim(),
      skills: String(body.skills || "").trim(),
      stream: String(body.stream || "").trim(),
      graduation_year: String(body.graduation_year || "").trim(),
      experience_type: String(body.experience_type || "").trim(),
      location: String(body.location || "").trim(),
      trainer: String(body.trainer || "").trim(),
    };
    const batchName = String(body.batch || "").trim();

    for (const [k, v] of Object.entries(fields)) {
      if (!v) {
        return jsonResponse({ ok: false, error: `Please fill in ${k.replace("_", " ")}.` }, 400);
      }
    }
    if (!fields.email.includes("@")) {
      return jsonResponse({ ok: false, error: "Please enter a valid email address." }, 400);
    }
    const normPhone = normalizePhone(fields.phone);
    if (normPhone.length < 10) {
      return jsonResponse({ ok: false, error: "Please enter a valid 10-digit phone number." }, 400);
    }
    if (fields.password.length < 6) {
      return jsonResponse({ ok: false, error: "Password must be at least 6 characters." }, 400);
    }

    try {
      const pwHash = await sha256Hex(`${fields.email}:${fields.password}`);
      const istNow = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().replace("T", " ").slice(0, 19) + " IST";

      if (isD1Enabled(env)) {
        const dup = await env.DB.prepare("SELECT email, phone FROM students WHERE email = ? OR phone = ? LIMIT 1")
          .bind(fields.email, normPhone)
          .first();
        if (dup) {
          return jsonResponse(
            {
              ok: false,
              error:
                dup.email === fields.email
                  ? "This email is already registered. Please log in instead."
                  : "This phone number is already registered. Please log in instead.",
            },
            409
          );
        }
        await env.DB.prepare(
          `INSERT INTO students (email, registered_at, name, phone, password_hash, donor, college, skills, stream, graduation_year, experience_type, location, trainer, batch)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
          .bind(
            fields.email,
            istNow,
            fields.name,
            normPhone,
            pwHash,
            fields.project,
            fields.college,
            fields.skills,
            fields.stream,
            fields.graduation_year,
            fields.experience_type,
            fields.location,
            fields.trainer,
            batchName
          )
          .run();

        if (env.GOOGLE_SERVICE_ACCOUNT_JSON) {
          bgMirror(
            context,
            (async () => {
              const accessToken = await getGoogleAccessToken(env);
              await sheetsAppendRow(
                studentSheetId,
                "Sheet1!A:M",
                [
                  istNow, fields.name, fields.email, fields.phone, pwHash,
                  fields.project, fields.college, fields.skills, fields.stream,
                  fields.graduation_year, fields.experience_type, fields.location, fields.trainer,
                ],
                accessToken
              );
            })()
          );
        }

        const sessionToken = await signStudentToken(fields.email, env);
        return jsonResponse({
          ok: true,
          role: "student",
          token: sessionToken,
          student: {
            name: fields.name, email: fields.email, phone: normPhone, project: fields.project,
            college: fields.college, skills: fields.skills, stream: fields.stream,
            graduation_year: fields.graduation_year, experience_type: fields.experience_type,
            location: fields.location, trainer: fields.trainer, batch: batchName,
          },
        });
      }

      const accessToken = await getGoogleAccessToken(env);
      const existingContacts = await sheetsGetValues(studentSheetId, "Sheet1!C2:D", accessToken);
      const duplicateEmail = existingContacts.some(
        (r) => String(r[0] || "").trim().toLowerCase() === fields.email
      );
      if (duplicateEmail) {
        return jsonResponse(
          { ok: false, error: "This email is already registered. Please log in instead." },
          409
        );
      }
      const duplicatePhone = existingContacts.some(
        (r) => normalizePhone(r[1]) === normPhone
      );
      if (duplicatePhone) {
        return jsonResponse(
          { ok: false, error: "This phone number is already registered. Please log in instead." },
          409
        );
      }

      await sheetsAppendRow(
        studentSheetId,
        "Sheet1!A:M",
        [
          istNow,
          fields.name,
          fields.email,
          fields.phone,
          pwHash,
          fields.project,
          fields.college,
          fields.skills,
          fields.stream,
          fields.graduation_year,
          fields.experience_type,
          fields.location,
          fields.trainer,
        ],
        accessToken
      );

      const sessionToken = await signStudentToken(fields.email, env);
      return jsonResponse({
        ok: true,
        role: "student",
        token: sessionToken,
        student: { name: fields.name, email: fields.email, project: fields.project },
      });
    } catch (err) {
      return jsonResponse({ ok: false, error: "Registration failed: " + err.message }, 500);
    }
  }

  if (path === "/api/auth" && request.method === "POST") {
    let body = {};
    try {
      body = await request.json();
    } catch {
      body = {};
    }

    // Individual Student (Email OR Phone No) + Password login
    const rawIdentifier = String(body.identifier || body.email || body.phone || "").trim();
    if (body.expected_role === "student" && rawIdentifier && body.password) {
      const password = String(body.password || "");
      const isEmail = rawIdentifier.includes("@");
      const idEmail = rawIdentifier.toLowerCase();
      const idPhone = normalizePhone(rawIdentifier);
      if (!isEmail && idPhone.length < 10) {
        return jsonResponse({ ok: false, error: "Please enter a valid email or 10-digit phone number." }, 400);
      }
      try {
        if (isD1Enabled(env)) {
          const stu = isEmail
            ? await env.DB.prepare("SELECT * FROM students WHERE email = ? LIMIT 1").bind(idEmail).first()
            : await env.DB.prepare("SELECT * FROM students WHERE phone = ? LIMIT 1").bind(idPhone).first();
          if (stu) {
            const pwHash = await sha256Hex(`${stu.email}:${password}`);
            if (stu.password_hash !== pwHash) {
              return jsonResponse({ ok: false, error: "Invalid email/phone or password." }, 401);
            }
            const sessionToken = await signStudentToken(stu.email, env);
            bgMirror(context, recordUserActivity(env, { email: stu.email, name: stu.name, role: "student", batchName: stu.batch, donor: stu.donor }));
            return jsonResponse({
              ok: true,
              role: "student",
              token: sessionToken,
              student: {
                name: stu.name || "Student",
                email: stu.email,
                phone: stu.phone || "",
                project: stu.donor || "",
                college: stu.college || "",
                skills: stu.skills || "",
                stream: stu.stream || "",
                graduation_year: stu.graduation_year || "",
                experience_type: stu.experience_type || "",
                location: stu.location || "",
                trainer: stu.trainer || "",
                batch: stu.batch || "",
              },
            });
          }
          const cnt = await env.DB.prepare("SELECT COUNT(*) as c FROM students").first();
          if (cnt && cnt.c > 0) {
            return jsonResponse({ ok: false, error: "Invalid email/phone or password." }, 401);
          }
        }
        const accessToken = await getGoogleAccessToken(env);
        const rows = await sheetsGetValues(studentSheetId, "Sheet1!A2:N", accessToken);
        const row = rows.find((r) =>
          isEmail
            ? String(r[2] || "").trim().toLowerCase() === idEmail
            : normalizePhone(r[3]) === idPhone
        );
        if (!row) {
          return jsonResponse({ ok: false, error: "Invalid email/phone or password." }, 401);
        }
        const rowEmail = String(row[2] || "").trim().toLowerCase();
        const pwHash = await sha256Hex(`${rowEmail}:${password}`);
        if (String(row[4] || "").trim() !== pwHash) {
          return jsonResponse({ ok: false, error: "Invalid email/phone or password." }, 401);
        }
        const sessionToken = await signStudentToken(rowEmail, env);
        return jsonResponse({
          ok: true,
          role: "student",
          token: sessionToken,
          student: {
            name: row[1] || "Student",
            email: rowEmail,
            phone: row[3] || "",
            project: row[5] || "",
            college: row[6] || "",
            skills: row[7] || "",
            stream: row[8] || "",
            graduation_year: row[9] || "",
            experience_type: row[10] || "",
            location: row[11] || "",
            trainer: row[12] || "",
            batch: row[13] || "",
          },
        });
      } catch (err) {
        return jsonResponse({ ok: false, error: "Login error: " + err.message }, 500);
      }
    }

    // Individual Faculty (Email + Password) login
    if (body.expected_role === "faculty" && rawIdentifier && body.password) {
      const idEmail = rawIdentifier.toLowerCase();
      const password = String(body.password || "");
      try {
        if (isD1Enabled(env)) {
          const fac = await env.DB.prepare("SELECT * FROM faculty WHERE email = ? LIMIT 1").bind(idEmail).first();
          if (fac) {
            const pwHash = await sha256Hex(`${idEmail}:${password}`);
            if (fac.password_hash !== pwHash) {
              return jsonResponse({ ok: false, error: "Invalid faculty email or password." }, 401);
            }
            const sessionToken = await signRoleToken("fac", idEmail, env);
            bgMirror(context, recordUserActivity(env, { email: idEmail, name: fac.name, role: "faculty", batchName: "", donor: fac.donors }));
            return jsonResponse({
              ok: true,
              role: "faculty",
              token: sessionToken,
              faculty: {
                id: fac.id || "",
                name: fac.name || "Faculty",
                email: idEmail,
                phone: fac.phone || "",
                subjects: fac.subjects || "",
                donors: fac.donors || "",
              },
            });
          }
        }
        const accessToken = await getGoogleAccessToken(env);
        await ensureSheetTab(studentSheetId, SHEET_TABS.faculty, accessToken);
        const rows = await sheetsGetValues(studentSheetId, "Faculty!A2:I", accessToken);
        const row = rows.find((r) => String(r[2] || "").trim().toLowerCase() === idEmail);
        if (!row) {
          return jsonResponse({ ok: false, error: "Faculty account not found." }, 401);
        }
        const pwHash = await sha256Hex(`${idEmail}:${password}`);
        if (String(row[3] || "").trim() !== pwHash) {
          return jsonResponse({ ok: false, error: "Invalid faculty email or password." }, 401);
        }
        const sessionToken = await signRoleToken("fac", idEmail, env);
        return jsonResponse({
          ok: true,
          role: "faculty",
          token: sessionToken,
          faculty: {
            id: row[0] || "",
            name: row[1] || "Faculty",
            email: idEmail,
            phone: row[4] || "",
            subjects: row[5] || "",
            donors: row[6] || "",
          },
        });
      } catch (err) {
        return jsonResponse({ ok: false, error: "Faculty login error: " + err.message }, 500);
      }
    }

    // Individual Admin / Sub-Admin (Email + Password) login
    if (body.expected_role === "admin" && rawIdentifier && body.password) {
      const idEmail = rawIdentifier.toLowerCase();
      const password = String(body.password || "");
      try {
        if (!isD1Enabled(env)) {
          return jsonResponse({ ok: false, error: "Cloudflare D1 is required for individual admin login." }, 503);
        }
        await ensureGeoTables(env);
        const adm = await env.DB.prepare("SELECT * FROM admin_users WHERE LOWER(email) = ? LIMIT 1").bind(idEmail).first();
        if (!adm) {
          return jsonResponse({ ok: false, error: "Admin account not found." }, 401);
        }
        const pwHash = await sha256Hex(`${idEmail}:${password}`);
        if (adm.password_hash !== pwHash) {
          return jsonResponse({ ok: false, error: "Invalid admin email or password." }, 401);
        }
        const tier = adm.admin_tier === "master" ? "master" : "sub";
        const token = await signRoleToken(tier === "master" ? "adm" : "sad", idEmail, env);
        return jsonResponse({
          ok: true,
          role: "admin",
          admin_tier: tier,
          token,
          admin: { name: adm.name || (tier === "master" ? "Master Admin" : "Sub-Admin"), email: idEmail, admin_tier: tier },
        });
      } catch (err) {
        return jsonResponse({ ok: false, error: "Admin login error: " + err.message }, 500);
      }
    }

    const role = await resolveRole(request, env, body.passcode);
    if (!role) {
      return jsonResponse({ ok: false, error: "Invalid credentials. Please check and try again." }, 401);
    }
    if (body.expected_role && body.expected_role !== role) {
      return jsonResponse(
        {
          ok: false,
          error: `That passcode belongs to ${role.toUpperCase()}, not ${body.expected_role.toUpperCase()}.`,
        },
        401
      );
    }
    if (role === "faculty") {
      const token = await signRoleToken("fac", "faculty@quantumlearnings.in", env);
      return jsonResponse({
        ok: true,
        role: "faculty",
        token,
        faculty: { id: "FAC_DEFAULT", name: "Faculty Member", email: "faculty@quantumlearnings.in", subjects: "", donors: "" },
      });
    }
    if (role === "admin") {
      const token = await signRoleToken("adm", "admin@quantumlearnings.in", env);
      return jsonResponse({
        ok: true,
        role: "admin",
        admin_tier: "master",
        token,
        admin: { name: "Master Admin", email: "admin@quantumlearnings.in", admin_tier: "master" },
      });
    }
    return jsonResponse({ ok: true, role });
  }



  // Phase 4: Daily Usage Activity Ping (for persistent localStorage sessions)
  if (path === "/api/activity/ping" && request.method === "POST") {
    const auth = await resolveAuth(request, env);
    if ((auth.role !== "student" && auth.role !== "faculty") || !auth.email) {
      return jsonResponse({ ok: true, skipped: true });
    }
    try {
      if (isD1Enabled(env)) {
        await ensureGeoTables(env);
        let name = "";
        let batchName = "";
        let donor = "";
        if (auth.role === "student") {
          const s = await env.DB.prepare("SELECT name, batch, donor FROM students WHERE LOWER(email) = ? LIMIT 1").bind(auth.email.toLowerCase()).first();
          name = s?.name || ""; batchName = s?.batch || ""; donor = s?.donor || "";
        } else {
          const f = await env.DB.prepare("SELECT name, donors FROM faculty WHERE LOWER(email) = ? LIMIT 1").bind(auth.email.toLowerCase()).first();
          name = f?.name || ""; donor = f?.donors || "";
        }
        await recordUserActivity(env, { email: auth.email, name, role: auth.role, batchName, donor });
      }
      return jsonResponse({ ok: true, date: getIstParts().dateStr });
    } catch {
      return jsonResponse({ ok: true, skipped: true });
    }
  }

  return null;
}
