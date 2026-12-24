import {
  SEVENTY_TWO_HOURS_MS,
  DEFAULT_CONFIG,
  DEFAULT_WEBAPP_URL,
  DEFAULT_PROOF_FOLDER_ID,
  SHEET_TABS,
  MAX_GPS_ACCURACY_M,
  DEFAULT_ACTIVE_DAYS,
  getIstParts,
  getIstWeekKey,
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

export async function handleStudentRoutes(context, url, path, cfg) {
  const { request, env } = context;
  const { owner, repo, workflow, studentSheetId } = cfg;

  if (path === "/api/track-apply" && request.method === "POST") {
    const token = (
      request.headers.get("X-Portal-Passcode") ||
      request.headers.get("X-HR-Passcode") ||
      ""
    ).trim();
    const stuEmail = await verifyStudentToken(token, env);
    if (!stuEmail) {
      return jsonResponse({ ok: false, error: "Individual student login required to track applications." }, 401);
    }
    let body = {};
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ ok: false, error: "Invalid JSON body" }, 400);
    }
    const sheetId = String(body.sheet_id || "").trim();
    const jobTitle = String(body.title || "").trim();
    const company = String(body.company || "").trim();
    const applyUrl = String(body.apply_url || "").trim();

    try {
      const istNow = istNowStr();
      let stuProfile = null;
      if (isD1Enabled(env)) {
        stuProfile = await env.DB.prepare("SELECT * FROM students WHERE email = ? LIMIT 1").bind(stuEmail).first();
      }
      let accessToken = null;
      if (!stuProfile) {
        accessToken = await getGoogleAccessToken(env);
        const rows = await sheetsGetValues(studentSheetId, "Sheet1!A2:N", accessToken);
        const match = rows.find((r) => String(r[2] || "").trim().toLowerCase() === stuEmail);
        if (match) {
          stuProfile = {
            name: match[1] || "", email: match[2] || stuEmail, phone: match[3] || "",
            donor: match[5] || "", college: match[6] || "", skills: match[7] || "",
            stream: match[8] || "", graduation_year: match[9] || "", experience_type: match[10] || "",
            location: match[11] || "", trainer: match[12] || "", batch: match[13] || "",
          };
        }
      }
      if (!stuProfile) {
        return jsonResponse({ ok: false, error: "Student profile not found" }, 404);
      }

      if (isD1Enabled(env)) {
        await env.DB.prepare(
          `INSERT INTO student_applications (applied_at, student_email, student_name, batch, donor, job_title, company, apply_url, proof_url, assessment_score, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', '', 'Applied')`
        ).bind(istNow, stuEmail, stuProfile.name || "", stuProfile.batch || "", stuProfile.donor || "", jobTitle, company, applyUrl).run();
      }

      const studentPayload = {
        applied_at: istNow,
        name: stuProfile.name || "",
        email: stuProfile.email || stuEmail,
        phone: stuProfile.phone || "",
        project: stuProfile.donor || "",
        college: stuProfile.college || "",
        skills: stuProfile.skills || "",
        stream: stuProfile.stream || "",
        graduation_year: stuProfile.graduation_year || "",
        experience_type: stuProfile.experience_type || "",
        location: stuProfile.location || "",
        trainer: stuProfile.trainer || "",
      };

      const mirrorWork = (async () => {
        if (sheetId) {
          const webappUrl = (env.NEW_DRIVE_WEBAPP_URL || DEFAULT_WEBAPP_URL).trim();
          await fetch(webappUrl, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "append_applicant", sheet_id: sheetId, student: studentPayload }),
          });
        }
        if (env.GOOGLE_SERVICE_ACCOUNT_JSON) {
          const tok = accessToken || (await getGoogleAccessToken(env));
          await ensureSheetTab(studentSheetId, SHEET_TABS.applications, tok);
          await sheetsAppendRow(
            studentSheetId,
            "StudentApplications!A:K",
            [istNow, stuEmail, stuProfile.name || "", stuProfile.batch || "", stuProfile.donor || "", jobTitle, company, applyUrl, "", "", "Applied"],
            tok
          );
        }
      })();
      bgMirror(context, mirrorWork);
      return jsonResponse({ ok: true, tracked: true });
    } catch (err) {
      return jsonResponse({ ok: false, error: "Track apply failed: " + err.message }, 500);
    }
  }

  if (path === "/api/upload-proof" && request.method === "POST") {
    const token = (
      request.headers.get("X-Portal-Passcode") ||
      request.headers.get("X-HR-Passcode") ||
      ""
    ).trim();
    const role = await resolveRole(request, env);
    if (!role) {
      return jsonResponse({ ok: false, error: "Please log in to upload application proof." }, 401);
    }

    let body = {};
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ ok: false, error: "Invalid JSON body" }, 400);
    }

    const company = String(body.company || "Company").trim();
    const title = String(body.title || "Job").trim();
    const mimeType = String(body.mimeType || "image/png").trim();
    const base64 = String(body.base64 || "").trim();
    if (!base64) {
      return jsonResponse({ ok: false, error: "Missing screenshot image data." }, 400);
    }
    if (!mimeType.startsWith("image/")) {
      return jsonResponse({ ok: false, error: "Only image files (PNG/JPG/WEBP) are allowed." }, 400);
    }
    if (base64.length > 7 * 1024 * 1024) {
      return jsonResponse({ ok: false, error: "Image is too large (max ~5 MB)." }, 400);
    }

    let studentLabel = "Student";
    const stuEmail = await verifyStudentToken(token, env);
    if (stuEmail && env.GOOGLE_SERVICE_ACCOUNT_JSON) {
      try {
        const accessToken = await getGoogleAccessToken(env);
        const rows = await sheetsGetValues(studentSheetId, "Sheet1!A2:M", accessToken);
        const match = rows.find((r) => String(r[2] || "").trim().toLowerCase() === stuEmail);
        const stuName = match ? String(match[1] || "").trim() : "";
        studentLabel = `${stuName || "Student"}_${stuEmail}`.replace(/[^a-zA-Z0-9_.-]+/g, "_");
      } catch {
        studentLabel = stuEmail.replace(/[^a-zA-Z0-9_.-]+/g, "_");
      }
    }

    const ext = (mimeType.split("/")[1] || "png").replace(/[^a-z0-9]/gi, "") || "png";
    const stamp = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().replace(/[:.T-]/g, "").slice(0, 14);
    const fileName = `${studentLabel}_${stamp}.${ext}`;

    try {
      const webappUrl = (env.NEW_DRIVE_WEBAPP_URL || DEFAULT_WEBAPP_URL).trim();
      const upRes = await fetch(webappUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "upload_proof",
          folderId: (env.PROOF_FOLDER_ID || DEFAULT_PROOF_FOLDER_ID).trim(),
          company,
          title,
          fileName,
          mimeType,
          base64,
        }),
      });
      const upData = await upRes.json();
      if (upData.ok && stuEmail) {
        const now = istNowStr();
        const stuName = studentLabel.split("_")[0] || "Student";
        if (isD1Enabled(env)) {
          await env.DB.prepare(
            `INSERT INTO student_applications (applied_at, student_email, student_name, batch, donor, job_title, company, apply_url, proof_url, assessment_score, status)
             VALUES (?, ?, ?, '', '', ?, ?, '', ?, '', 'Proof Uploaded')`
          ).bind(now, stuEmail, stuName, title, company, upData.file_url || "").run();
        }
        if (env.GOOGLE_SERVICE_ACCOUNT_JSON) {
          bgMirror(
            context,
            (async () => {
              const accessToken = await getGoogleAccessToken(env);
              await ensureSheetTab(studentSheetId, SHEET_TABS.applications, accessToken);
              await sheetsAppendRow(
                studentSheetId,
                "StudentApplications!A:K",
                [now, stuEmail, stuName, "", "", title, company, "", upData.file_url || "", "", "Proof Uploaded"],
                accessToken
              );
            })()
          );
        }
      }
      return jsonResponse({ ok: Boolean(upData.ok), ...upData }, upData.ok ? 200 : 500);
    } catch (err) {
      return jsonResponse({ ok: false, error: "Upload proof failed: " + err.message }, 500);
    }
  }

  if (path === "/api/assessment" && request.method === "POST") {
    const role = await resolveRole(request, env);
    if (!role) {
      return jsonResponse({ ok: false, error: "Please log in to take the assessment." }, 401);
    }
    let body = {};
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ ok: false, error: "Invalid JSON body" }, 400);
    }
    const applyUrl = String(body.apply_url || "").trim().toLowerCase();
    const title = String(body.title || "Fresher Role").trim();
    const company = String(body.company || "Company").trim();
    const skills = String(body.skills || body.tech_category || "Programming, SQL, Problem Solving").trim();

    if (applyUrl) {
      const mapRes = await fetchGithubJsonFile(owner, repo, ".github/assessments_map.json", env);
      if (mapRes.data && mapRes.data[applyUrl] && Array.isArray(mapRes.data[applyUrl].questions)) {
        return jsonResponse({
          ok: true,
          cached: true,
          questions: mapRes.data[applyUrl].questions,
        });
      }
    }

    // Optional on-demand fallback using Groq/OpenRouter if configured in Cloudflare Secrets
    const groqKey = (env.GROQ_API_KEY || "").trim();
    const orKey = (env.OPENROUTER_API_KEY || "").trim();
    if (!groqKey && !orKey) {
      return jsonResponse(
        { ok: false, error: "Assessment is available for today's newly scraped jobs and upcoming runs." },
        404
      );
    }

    const prompt = `Generate EXACTLY 14 multiple-choice questions (10 technical on skills/role + 4 logical/scenario) for a fresher applying to ${title} at ${company}. Skills: ${skills.slice(0, 300)}. Return ONLY a valid JSON array of objects: [{"q":"...","options":["A","B","C","D"],"answer":0,"explanation":"..."}].`;
    try {
      const apiEndpoint = groqKey
        ? "https://api.groq.com/openai/v1/chat/completions"
        : "https://openrouter.ai/api/v1/chat/completions";
      const apiKey = groqKey || orKey;
      const model = groqKey ? "llama-3.3-70b-versatile" : "google/gemma-4-26b-a4b-it:free";
      const llmRes = await fetch(apiEndpoint, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model,
          messages: [
            { role: "system", content: "Return ONLY a valid JSON array of 14 MCQs." },
            { role: "user", content: prompt },
          ],
          temperature: 0.4,
        }),
      });
      const llmData = await llmRes.json();
      let content = llmData.choices?.[0]?.message?.content || "";
      content = content.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
      const match = content.match(/\[[\s\S]*\]/);
      const parsed = JSON.parse(match ? match[0] : content);
      const valid = (Array.isArray(parsed) ? parsed : []).filter(
        (x) => x && x.q && Array.isArray(x.options) && x.options.length === 4 && [0, 1, 2, 3].includes(x.answer)
      ).slice(0, 15);
      if (valid.length < 10) {
        return jsonResponse({ ok: false, error: "Could not generate enough valid MCQs." }, 500);
      }
      return jsonResponse({ ok: true, cached: false, questions: valid });
    } catch (err) {
      return jsonResponse({ ok: false, error: "Assessment generation failed: " + err.message }, 500);
    }
  }


  if (path === "/api/student/assessments" && request.method === "GET") {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "student") return jsonResponse({ ok: false, error: "Student access required" }, 401);
    try {
      if (isD1Enabled(env)) {
        const stu = auth.email
          ? await env.DB.prepare("SELECT batch, donor FROM students WHERE email = ? LIMIT 1").bind(auth.email).first()
          : null;
        const stuBatch = stu ? String(stu.batch || "").trim().toLowerCase() : "";
        const stuDonor = stu ? String(stu.donor || "").trim().toLowerCase() : "";

        const [asmRes, resRes] = await Promise.all([
          env.DB.prepare("SELECT * FROM assessments ORDER BY rowid DESC").all(),
          auth.email
            ? env.DB.prepare("SELECT * FROM assessment_results WHERE student_email = ?").bind(auth.email).all()
            : Promise.resolve({ results: [] }),
        ]);

        const myResults = new Map();
        for (const r of resRes.results || []) {
          myResults.set(String(r.assessment_id || "").trim(), {
            submitted_at: r.submitted_at,
            score: Number(r.score || 0),
            total: Number(r.total || 0),
            percentage: Number(r.percentage || 0),
            status: r.status || "Completed",
          });
        }

        const assessments = (asmRes.results || [])
          .filter((a) => {
            if (!stu) return true;
            const aBatch = String(a.batch || "").trim().toLowerCase();
            const aDonor = String(a.donor || "").trim().toLowerCase();
            if (aBatch && stuBatch) return aBatch === stuBatch;
            if (aDonor && stuDonor) return aDonor === stuDonor;
            return !aBatch && !aDonor;
          })
          .map((a) => {
            let questions = [];
            try { questions = JSON.parse(a.questions_json || "[]"); } catch { questions = []; }
            return {
              id: a.id,
              subject: a.subject,
              topic: a.topic,
              donor: a.donor,
              batch: a.batch,
              faculty_name: a.faculty_name,
              title: a.title,
              created_at: a.created_at,
              questions,
              result: myResults.get(a.id) || null,
            };
          });
        return jsonResponse({ ok: true, assessments });
      }

      const accessToken = await getGoogleAccessToken(env);
      await Promise.all([
        ensureSheetTab(studentSheetId, SHEET_TABS.assessments, accessToken),
        ensureSheetTab(studentSheetId, SHEET_TABS.results, accessToken),
      ]);
      const [stuRows, assessRows, resRows] = await Promise.all([
        sheetsGetValues(studentSheetId, "Sheet1!A2:N", accessToken),
        sheetsGetValues(studentSheetId, "Assessments!A2:L", accessToken),
        sheetsGetValues(studentSheetId, "AssessmentResults!A2:M", accessToken),
      ]);
      const stu = auth.email ? stuRows.find((r) => String(r[2] || "").trim().toLowerCase() === auth.email) : null;
      const stuBatch = stu ? String(stu[13] || "").trim().toLowerCase() : "";
      const stuDonor = stu ? String(stu[5] || "").trim().toLowerCase() : "";

      const myResults = new Map();
      if (auth.email) {
        for (const r of resRows) {
          if (String(r[5] || "").trim().toLowerCase() === auth.email) {
            myResults.set(String(r[1] || "").trim(), {
              submitted_at: r[0],
              score: Number(r[9] || 0),
              total: Number(r[10] || 0),
              percentage: Number(r[11] || 0),
              status: r[12] || "Completed",
            });
          }
        }
      }

      const assessments = assessRows
        .filter((a) => {
          if (!a[0]) return false;
          if (!stu) return true;
          const aBatch = String(a[5] || "").trim().toLowerCase();
          const aDonor = String(a[4] || "").trim().toLowerCase();
          if (aBatch && stuBatch) return aBatch === stuBatch;
          if (aDonor && stuDonor) return aDonor === stuDonor;
          return !aBatch && !aDonor;
        })
        .reverse()
        .map((a) => {
          let questions = [];
          try {
            questions = JSON.parse(a[9] || "[]");
          } catch {
            questions = [];
          }
          return {
            id: a[0],
            subject: a[2],
            topic: a[3],
            donor: a[4],
            batch: a[5],
            faculty_name: a[7],
            title: a[8],
            created_at: a[10],
            questions,
            result: myResults.get(a[0]) || null,
          };
        });
      return jsonResponse({ ok: true, assessments });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }

  if (path === "/api/student/submit-assessment" && request.method === "POST") {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "student") return jsonResponse({ ok: false, error: "Student access required" }, 401);
    try {
      const body = await request.json();
      const score = Number(body.score || 0);
      const total = Math.max(1, Number(body.total || 1));
      const pct = Math.round((score / total) * 100);
      const status = pct >= 60 ? "Passed" : "Needs Review";
      const asmId = String(body.assessment_id || makeId("JOB_ASM"));
      const asmType = String(body.assessment_type || "Topic");
      const title = String(body.title || "Assessment");
      const topicOrCompany = String(body.topic_or_company || "");
      const now = istNowStr();

      if (isD1Enabled(env)) {
        const stu = auth.email
          ? await env.DB.prepare("SELECT name, batch, donor FROM students WHERE email = ? LIMIT 1").bind(auth.email).first()
          : null;
        const stuName = stu ? stu.name || "Student" : String(body.student_name || "Student");
        const stuBatch = stu ? stu.batch || "" : "";
        const stuDonor = stu ? stu.donor || "" : "";
        const sEmail = auth.email || "anonymous@student";
        if (auth.email) {
          await env.DB.prepare("DELETE FROM assessment_results WHERE student_email = ? AND assessment_id = ?").bind(sEmail, asmId).run();
        }
        await env.DB.prepare(
          `INSERT INTO assessment_results (submitted_at, assessment_id, assessment_type, title, topic_or_company, student_email, student_name, batch, donor, score, total, percentage, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
          .bind(now, asmId, asmType, title, topicOrCompany, sEmail, stuName, stuBatch, stuDonor, score, total, pct, status)
          .run();

        if (env.GOOGLE_SERVICE_ACCOUNT_JSON) {
          bgMirror(
            context,
            (async () => {
              const accessToken = await getGoogleAccessToken(env);
              await ensureSheetTab(studentSheetId, SHEET_TABS.results, accessToken);
              await sheetsAppendRow(
                studentSheetId,
                "AssessmentResults!A:M",
                [now, asmId, asmType, title, topicOrCompany, auth.email || "anonymous@student", stuName, stuBatch, stuDonor, score, total, pct, status],
                accessToken
              );
            })()
          );
        }
        return jsonResponse({ ok: true, percentage: pct, status });
      }

      const accessToken = await getGoogleAccessToken(env);
      await ensureSheetTab(studentSheetId, SHEET_TABS.results, accessToken);
      const stuRows = await sheetsGetValues(studentSheetId, "Sheet1!A2:N", accessToken);
      const stu = auth.email ? stuRows.find((r) => String(r[2] || "").trim().toLowerCase() === auth.email) : null;
      await sheetsAppendRow(
        studentSheetId,
        "AssessmentResults!A:M",
        [
          now,
          asmId,
          asmType,
          title,
          topicOrCompany,
          auth.email || "anonymous@student",
          stu ? stu[1] || "Student" : String(body.student_name || "Student"),
          stu ? stu[13] || "" : "",
          stu ? stu[5] || "" : "",
          score,
          total,
          pct,
          status,
        ],
        accessToken
      );
      return jsonResponse({ ok: true, percentage: pct, status });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }

  if (path === "/api/student/applications" && request.method === "GET") {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "student") return jsonResponse({ ok: false, error: "Student access required" }, 401);
    try {
      const email = (auth.email || "").toLowerCase();
      if (isD1Enabled(env)) {
        if (!email) return jsonResponse({ ok: true, applications: [], assessments: [] });
        const [appRes, resRes] = await Promise.all([
          env.DB.prepare("SELECT * FROM student_applications WHERE student_email = ? ORDER BY id DESC").bind(email).all(),
          env.DB.prepare("SELECT * FROM assessment_results WHERE student_email = ? ORDER BY id DESC").bind(email).all(),
        ]);
        const applications = (appRes.results || []).map((r) => ({
          applied_at: r.applied_at,
          job_title: r.job_title,
          company: r.company,
          apply_url: r.apply_url,
          proof_url: r.proof_url,
          status: r.status || "Applied",
        }));
        const assessments = (resRes.results || []).map((r) => ({
          submitted_at: r.submitted_at,
          assessment_id: r.assessment_id,
          type: r.assessment_type,
          title: r.title,
          topic_or_company: r.topic_or_company,
          score: Number(r.score || 0),
          total: Number(r.total || 0),
          percentage: Number(r.percentage || 0),
          status: r.status || "Completed",
        }));
        return jsonResponse({ ok: true, applications, assessments });
      }
      const accessToken = await getGoogleAccessToken(env);
      await Promise.all([
        ensureSheetTab(studentSheetId, SHEET_TABS.applications, accessToken),
        ensureSheetTab(studentSheetId, SHEET_TABS.results, accessToken),
      ]);
      const [appRows, resRows] = await Promise.all([
        sheetsGetValues(studentSheetId, "StudentApplications!A2:K", accessToken),
        sheetsGetValues(studentSheetId, "AssessmentResults!A2:M", accessToken),
      ]);
      const applications = email
        ? appRows
            .filter((r) => String(r[1] || "").trim().toLowerCase() === email)
            .reverse()
            .map((r) => ({
              applied_at: r[0],
              job_title: r[5],
              company: r[6],
              apply_url: r[7],
              proof_url: r[8],
              status: r[10] || "Applied",
            }))
        : [];
      const assessments = email
        ? resRows
            .filter((r) => String(r[5] || "").trim().toLowerCase() === email)
            .reverse()
            .map((r) => ({
              submitted_at: r[0],
              assessment_id: r[1],
              type: r[2],
              title: r[3],
              topic_or_company: r[4],
              score: Number(r[9] || 0),
              total: Number(r[10] || 0),
              percentage: Number(r[11] || 0),
              status: r[12] || "Completed",
            }))
        : [];
      return jsonResponse({ ok: true, applications, assessments });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }

  if (path === "/api/student/profile" && request.method === "POST") {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "student" || !auth.email) {
      return jsonResponse({ ok: false, error: "Please log in with your student email/phone to update your profile." }, 401);
    }
    try {
      const body = await request.json();

      if (isD1Enabled(env)) {
        const cur = await env.DB.prepare("SELECT * FROM students WHERE email = ? LIMIT 1").bind(auth.email).first();
        if (cur) {
          const name = String(body.name || cur.name || "").trim();
          const phone = normalizePhone(body.phone ?? cur.phone ?? "");
          if (!name) return jsonResponse({ ok: false, error: "Full name is required." }, 400);
          if (phone.length < 10) return jsonResponse({ ok: false, error: "Please enter a valid 10-digit phone number." }, 400);
          let pwHash = String(cur.password_hash || "").trim();
          const newPw = String(body.new_password || "").trim();
          if (newPw) {
            if (newPw.length < 6) return jsonResponse({ ok: false, error: "New password must be at least 6 characters." }, 400);
            pwHash = await sha256Hex(`${auth.email}:${newPw}`);
          }
          const updated = {
            name,
            email: auth.email,
            phone,
            project: String(body.project ?? cur.donor ?? "").trim(),
            college: String(body.college ?? cur.college ?? "").trim(),
            skills: String(body.skills ?? cur.skills ?? "").trim(),
            stream: String(body.stream ?? cur.stream ?? "").trim(),
            graduation_year: String(body.graduation_year ?? cur.graduation_year ?? "").trim(),
            experience_type: String(body.experience_type ?? cur.experience_type ?? "Fresher").trim(),
            location: String(body.location ?? cur.location ?? "").trim(),
            trainer: String(body.trainer ?? cur.trainer ?? "").trim(),
            batch: String(cur.batch || "").trim(),
          };
          await env.DB.prepare(
            `UPDATE students SET name=?, phone=?, password_hash=?, donor=?, college=?, skills=?, stream=?, graduation_year=?, experience_type=?, location=?, trainer=? WHERE email=?`
          )
            .bind(
              updated.name, updated.phone, pwHash, updated.project, updated.college,
              updated.skills, updated.stream, updated.graduation_year, updated.experience_type,
              updated.location, updated.trainer, auth.email
            )
            .run();

          if (env.GOOGLE_SERVICE_ACCOUNT_JSON) {
            bgMirror(
              context,
              (async () => {
                const accessToken = await getGoogleAccessToken(env);
                const rows = await sheetsGetValues(studentSheetId, "Sheet1!A2:N", accessToken);
                const idx = rows.findIndex((r) => String(r[2] || "").trim().toLowerCase() === auth.email);
                if (idx !== -1) {
                  const rowNum = idx + 2;
                  await sheetsUpdateValues(
                    studentSheetId,
                    `Sheet1!B${rowNum}:M${rowNum}`,
                    [[
                      updated.name, auth.email, updated.phone, pwHash, updated.project,
                      updated.college, updated.skills, updated.stream, updated.graduation_year,
                      updated.experience_type, updated.location, updated.trainer,
                    ]],
                    accessToken
                  );
                }
              })()
            );
          }
          return jsonResponse({ ok: true, student: updated, message: "Profile updated successfully!" });
        }
      }

      const accessToken = await getGoogleAccessToken(env);
      const rows = await sheetsGetValues(studentSheetId, "Sheet1!A2:N", accessToken);
      const idx = rows.findIndex((r) => String(r[2] || "").trim().toLowerCase() === auth.email);
      if (idx === -1) {
        return jsonResponse({ ok: false, error: "Student record not found." }, 404);
      }
      const cur = rows[idx];
      const name = String(body.name || cur[1] || "").trim();
      const phone = normalizePhone(body.phone ?? cur[3] ?? "");
      if (!name) return jsonResponse({ ok: false, error: "Full name is required." }, 400);
      if (phone.length < 10) return jsonResponse({ ok: false, error: "Please enter a valid 10-digit phone number." }, 400);

      let pwHash = String(cur[4] || "").trim();
      const newPw = String(body.new_password || "").trim();
      if (newPw) {
        if (newPw.length < 6) return jsonResponse({ ok: false, error: "New password must be at least 6 characters." }, 400);
        pwHash = await sha256Hex(`${auth.email}:${newPw}`);
      }

      const updated = {
        name,
        email: auth.email,
        phone,
        project: String(body.project ?? cur[5] ?? "").trim(),
        college: String(body.college ?? cur[6] ?? "").trim(),
        skills: String(body.skills ?? cur[7] ?? "").trim(),
        stream: String(body.stream ?? cur[8] ?? "").trim(),
        graduation_year: String(body.graduation_year ?? cur[9] ?? "").trim(),
        experience_type: String(body.experience_type ?? cur[10] ?? "Fresher").trim(),
        location: String(body.location ?? cur[11] ?? "").trim(),
        trainer: String(body.trainer ?? cur[12] ?? "").trim(),
        batch: String(cur[13] || "").trim(),
      };

      const rowNum = idx + 2;
      await sheetsUpdateValues(
        studentSheetId,
        `Sheet1!B${rowNum}:M${rowNum}`,
        [[
          updated.name,
          cur[2] || auth.email,
          updated.phone,
          pwHash,
          updated.project,
          updated.college,
          updated.skills,
          updated.stream,
          updated.graduation_year,
          updated.experience_type,
          updated.location,
          updated.trainer,
        ]],
        accessToken
      );

      return jsonResponse({ ok: true, student: updated, message: "Profile updated successfully!" });
    } catch (err) {
      return jsonResponse({ ok: false, error: "Failed to update profile: " + err.message }, 500);
    }
  }

  // =========================================================================
  // GEOFENCE ATTENDANCE ENDPOINTS (Dual 1-Hour Windows, IST, D1 + Sheets)
  // =========================================================================


  // =========================================================================
  // PHASE 5: ANONYMOUS WEEKLY STUDENT FEEDBACK (Zero PII in weekly_feedback)
  // =========================================================================
  if (path === "/api/student/feedback-status" && request.method === "GET") {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "student") return jsonResponse({ ok: false, error: "Student access required" }, 401);
    if (!auth.email || !isD1Enabled(env)) {
      return jsonResponse({ ok: true, week_key: getIstWeekKey(), submitted: false, needs_individual_login: !auth.email });
    }
    try {
      await ensureGeoTables(env);
      const weekKey = getIstWeekKey();
      const secret = (env.HR_PASSCODE || env.GITHUB_PAT || "quantum-secret").trim();
      const subHash = await sha256Hex(`${auth.email.toLowerCase()}:${weekKey}:${secret}`);
      const [stu, done] = await Promise.all([
        env.DB.prepare("SELECT batch, donor, trainer FROM students WHERE LOWER(email) = ? LIMIT 1").bind(auth.email.toLowerCase()).first(),
        env.DB.prepare("SELECT submitted_at FROM weekly_feedback_submissions WHERE week_key = ? AND submission_hash = ? LIMIT 1").bind(weekKey, subHash).first(),
      ]);
      return jsonResponse({
        ok: true,
        week_key: weekKey,
        batch_name: stu?.batch || "",
        donor: stu?.donor || "",
        trainer: stu?.trainer || "",
        submitted: Boolean(done),
        submitted_at: done?.submitted_at || "",
      });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }

  if (path === "/api/student/feedback" && request.method === "POST") {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "student" || !auth.email) {
      return jsonResponse({ ok: false, error: "Please log in with your individual student account to submit weekly feedback." }, 401);
    }
    if (!isD1Enabled(env)) return jsonResponse({ ok: false, error: "Cloudflare D1 is required." }, 503);
    try {
      await ensureGeoTables(env);
      const body = await request.json();
      const weekKey = getIstWeekKey();
      const secret = (env.HR_PASSCODE || env.GITHUB_PAT || "quantum-secret").trim();
      const subHash = await sha256Hex(`${auth.email.toLowerCase()}:${weekKey}:${secret}`);

      const already = await env.DB.prepare(
        "SELECT week_key FROM weekly_feedback_submissions WHERE week_key = ? AND submission_hash = ? LIMIT 1"
      ).bind(weekKey, subHash).first();
      if (already) {
        return jsonResponse({ ok: false, error: `You have already submitted anonymous feedback for ${weekKey}. Thank you!` }, 409);
      }

      const clampRating = (v) => Math.max(1, Math.min(5, Math.round(Number(v) || 0)));
      const qConcepts = clampRating(body.q_concepts);
      const qExplanation = clampRating(body.q_explanation);
      const qPracticals = clampRating(body.q_practicals);
      const qDoubts = clampRating(body.q_doubts);
      const qInterviewQns = clampRating(body.q_interview_qns);
      const qOnTime = clampRating(body.q_on_time);
      const qTheoryPct = Math.max(0, Math.min(100, Math.round(Number(body.q_theory_pct ?? 50))));
      const suggestions = String(body.suggestions || "").trim().slice(0, 1500);

      // Look up ONLY batch/donor/faculty — NEVER store student email/name/phone!
      const stu = await env.DB.prepare("SELECT batch, donor, trainer FROM students WHERE LOWER(email) = ? LIMIT 1")
        .bind(auth.email.toLowerCase()).first();
      const batchName = String(stu?.batch || body.batch_name || "").trim();
      if (!batchName) {
        return jsonResponse({ ok: false, error: "No batch is assigned to your profile yet. Ask Admin to assign your batch first." }, 400);
      }
      const allBatches = await getBatchRowsHybrid(env, studentSheetId);
      const bat = allBatches.find((b) => String(b.name || "").trim().toLowerCase() === batchName.toLowerCase());
      const nowStr = getIstParts().fullStr;

      await env.DB.batch([
        env.DB.prepare("INSERT INTO weekly_feedback_submissions (week_key, submission_hash, submitted_at) VALUES (?, ?, ?)")
          .bind(weekKey, subHash, nowStr),
        env.DB.prepare(
          `INSERT INTO weekly_feedback
           (week_key, batch_name, donor, faculty_email, faculty_name, q_concepts, q_explanation, q_practicals, q_doubts, q_theory_pct, q_interview_qns, q_on_time, suggestions, submitted_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          weekKey, batchName, bat?.donor || stu?.donor || "", bat?.faculty_email || "", bat?.faculty_name || stu?.trainer || "",
          qConcepts, qExplanation, qPracticals, qDoubts, qTheoryPct, qInterviewQns, qOnTime, suggestions, nowStr
        ),
      ]);

      return jsonResponse({ ok: true, week_key: weekKey, message: `Anonymous feedback submitted for ${batchName} (${weekKey}). Your identity is completely concealed.` });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }

  return null;
}
