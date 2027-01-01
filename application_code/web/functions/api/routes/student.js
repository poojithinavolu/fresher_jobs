import {
  DEFAULT_WEBAPP_URL,
  DEFAULT_PROOF_FOLDER_ID,
  SHEET_TABS,
  FUNNEL_STAGE_RANKS,
  makeJobKey,
  shuffleArray,
  getIstParts,
  getIstWeekKey,
  istDateDiffDays,
  istNowStr,
  makeId,
  jsonResponse,
  sha256Hex,
  normalizePhone,
} from "../lib/config.js";
import { verifyStudentToken, resolveAuth, resolveRole } from "../lib/auth.js";
import {
  getGoogleAccessToken,
  sheetsGetValues,
  sheetsAppendRow,
  sheetsUpdateValues,
  ensureSheetTab,
  fetchGithubJsonFile,
  pickMcqsForTopic,
} from "../lib/sheets.js";
import { isD1Enabled, bgMirror, ensureGeoTables, getBatchRowsHybrid } from "../lib/db.js";
import { callLlmWithRouting } from "../lib/class_notes.js";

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
        await ensureGeoTables(env);
        const jKey = makeJobKey(applyUrl, jobTitle, company);
        const appliedRank = FUNNEL_STAGE_RANKS.Applied;
        await env.DB.batch([
          env.DB.prepare(
            `INSERT INTO student_applications (applied_at, student_email, student_name, batch, donor, job_title, company, apply_url, proof_url, assessment_score, status)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', '', 'Applied')`
          ).bind(istNow, stuEmail, stuProfile.name || "", stuProfile.batch || "", stuProfile.donor || "", jobTitle, company, applyUrl),
          env.DB.prepare(
            `INSERT INTO student_job_funnel (student_email, job_key, job_title, company, apply_url, stage, stage_rank, updated_at)
             VALUES (?, ?, ?, ?, ?, 'Applied', ?, ?)
             ON CONFLICT(student_email, job_key) DO UPDATE SET
               stage = CASE WHEN student_job_funnel.stage_rank < excluded.stage_rank AND student_job_funnel.stage != 'Rejected' THEN excluded.stage ELSE student_job_funnel.stage END,
               stage_rank = CASE WHEN student_job_funnel.stage_rank < excluded.stage_rank AND student_job_funnel.stage != 'Rejected' THEN excluded.stage_rank ELSE student_job_funnel.stage_rank END,
               updated_at = excluded.updated_at`
          ).bind(stuEmail.toLowerCase(), jKey, jobTitle, company, applyUrl, appliedRank, istNow),
        ]);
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
    let stuProfile = null;
    const stuEmail = await verifyStudentToken(token, env);
    if (stuEmail && isD1Enabled(env)) {
      try {
        stuProfile = await env.DB.prepare("SELECT name, batch, donor FROM students WHERE LOWER(email) = ? LIMIT 1").bind(stuEmail.toLowerCase()).first();
        if (stuProfile?.name) {
          studentLabel = `${String(stuProfile.name).trim()}_${stuEmail}`.replace(/[^a-zA-Z0-9_.-]+/g, "_");
        } else {
          studentLabel = stuEmail.replace(/[^a-zA-Z0-9_.-]+/g, "_");
        }
      } catch {
        studentLabel = stuEmail.replace(/[^a-zA-Z0-9_.-]+/g, "_");
      }
    }
    if (!stuProfile && stuEmail && env.GOOGLE_SERVICE_ACCOUNT_JSON) {
      try {
        const accessToken = await getGoogleAccessToken(env);
        const rows = await sheetsGetValues(studentSheetId, "Sheet1!A2:N", accessToken);
        const match = rows.find((r) => String(r[2] || "").trim().toLowerCase() === stuEmail);
        const stuName = match ? String(match[1] || "").trim() : "";
        if (match) {
          stuProfile = { name: stuName, batch: match[13] || "", donor: match[5] || "" };
        }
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
        const emailLow = stuEmail.toLowerCase();
        const stuName = String(stuProfile?.name || studentLabel.split("_")[0] || "Student").trim();
        const stuBatch = String(stuProfile?.batch || "").trim();
        const stuDonor = String(stuProfile?.donor || "").trim();
        const applyUrl = String(body.apply_url || "").trim();
        const fileUrl = String(upData.file_url || "").trim();
        if (isD1Enabled(env)) {
          await ensureGeoTables(env);
          const existingApp = await env.DB.prepare(
            `SELECT id, apply_url FROM student_applications
             WHERE LOWER(student_email) = ? AND LOWER(TRIM(company)) = ? AND LOWER(TRIM(job_title)) = ?
             ORDER BY id DESC LIMIT 1`
          ).bind(emailLow, company.toLowerCase(), title.toLowerCase()).first();
          const jKey = makeJobKey(applyUrl || existingApp?.apply_url || "", title, company);
          if (existingApp) {
            await env.DB.batch([
              env.DB.prepare(
                "UPDATE student_applications SET proof_url = ?, batch = COALESCE(NULLIF(batch, ''), ?), donor = COALESCE(NULLIF(donor, ''), ?), status = CASE WHEN status IN ('', 'Viewed', 'Prep Opened', 'Assessment Taken') THEN 'Proof Uploaded' ELSE status END WHERE id = ?"
              ).bind(fileUrl, stuBatch, stuDonor, existingApp.id),
              env.DB.prepare(
                `INSERT INTO student_job_funnel (student_email, job_key, job_title, company, apply_url, stage, stage_rank, updated_at)
                 VALUES (?, ?, ?, ?, ?, 'Applied', ?, ?)
                 ON CONFLICT(student_email, job_key) DO UPDATE SET
                   stage = CASE WHEN student_job_funnel.stage_rank < excluded.stage_rank AND student_job_funnel.stage != 'Rejected' THEN excluded.stage ELSE student_job_funnel.stage END,
                   stage_rank = CASE WHEN student_job_funnel.stage_rank < excluded.stage_rank AND student_job_funnel.stage != 'Rejected' THEN excluded.stage_rank ELSE student_job_funnel.stage_rank END,
                   updated_at = excluded.updated_at`
              ).bind(emailLow, jKey, title, company, applyUrl || existingApp.apply_url || "", FUNNEL_STAGE_RANKS.Applied, now),
            ]);
          } else {
            await env.DB.batch([
              env.DB.prepare(
                `INSERT INTO student_applications (applied_at, student_email, student_name, batch, donor, job_title, company, apply_url, proof_url, assessment_score, status)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', 'Applied')`
              ).bind(now, emailLow, stuName, stuBatch, stuDonor, title, company, applyUrl, fileUrl),
              env.DB.prepare(
                `INSERT INTO student_job_funnel (student_email, job_key, job_title, company, apply_url, stage, stage_rank, updated_at)
                 VALUES (?, ?, ?, ?, ?, 'Applied', ?, ?)
                 ON CONFLICT(student_email, job_key) DO UPDATE SET
                   stage = CASE WHEN student_job_funnel.stage_rank < excluded.stage_rank AND student_job_funnel.stage != 'Rejected' THEN excluded.stage ELSE student_job_funnel.stage END,
                   stage_rank = CASE WHEN student_job_funnel.stage_rank < excluded.stage_rank AND student_job_funnel.stage != 'Rejected' THEN excluded.stage_rank ELSE student_job_funnel.stage_rank END,
                   updated_at = excluded.updated_at`
              ).bind(emailLow, jKey, title, company, applyUrl, FUNNEL_STAGE_RANKS.Applied, now),
            ]);
          }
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
                [now, emailLow, stuName, stuBatch, stuDonor, title, company, applyUrl, fileUrl, "", "Proof Uploaded"],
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

    // On-demand fallback: Groq -> free OpenRouter -> paid OpenRouter last resort
    const prompt = `Generate EXACTLY 14 multiple-choice questions (10 technical on skills/role + 4 logical/scenario) for a fresher applying to ${title} at ${company}. Skills: ${skills.slice(0, 300)}. Return ONLY a valid JSON array of objects: [{"q":"...","options":["A","B","C","D"],"answer":0,"explanation":"..."}].`;
    try {
      const llmRes = await callLlmWithRouting(
        env,
        [
          { role: "system", content: "Return ONLY a valid JSON array of 14 MCQs." },
          { role: "user", content: prompt },
        ],
        { mode: "general", temperature: 0.4, maxTokens: 2400 }
      );
      if (!llmRes.ok) {
        return jsonResponse(
          { ok: false, error: "Assessment is available for today's newly scraped jobs and upcoming runs." },
          404
        );
      }
      let content = llmRes.text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
      const match = content.match(/\[[\s\S]*\]/);
      const parsed = JSON.parse(match ? match[0] : content);
      const valid = (Array.isArray(parsed) ? parsed : []).filter(
        (x) => x && x.q && Array.isArray(x.options) && x.options.length === 4 && [0, 1, 2, 3].includes(Number(x.answer))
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
          ? await env.DB.prepare("SELECT batch, donor FROM students WHERE LOWER(TRIM(email)) = ? LIMIT 1").bind(auth.email.toLowerCase()).first()
          : null;
        const stuBatch = stu ? String(stu.batch || "").trim().toLowerCase() : "";
        const stuDonor = stu ? String(stu.donor || "").trim().toLowerCase() : "";

        const [asmRes, resRes] = await Promise.all([
          env.DB.prepare("SELECT * FROM assessments ORDER BY rowid DESC").all(),
          auth.email
            ? env.DB.prepare("SELECT * FROM assessment_results WHERE LOWER(TRIM(student_email)) = ?").bind(auth.email.toLowerCase()).all()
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
        const insertStmt = env.DB.prepare(
          `INSERT INTO assessment_results (submitted_at, assessment_id, assessment_type, title, topic_or_company, student_email, student_name, batch, donor, score, total, percentage, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(now, asmId, asmType, title, topicOrCompany, sEmail, stuName, stuBatch, stuDonor, score, total, pct, status);
        if (auth.email) {
          await env.DB.batch([
            env.DB.prepare("DELETE FROM assessment_results WHERE student_email = ? AND assessment_id = ?").bind(sEmail, asmId),
            insertStmt,
          ]);
        } else {
          await insertStmt.run();
        }

        if (auth.email && String(asmType).toLowerCase() === "job") {
          try {
            await ensureGeoTables(env);
            const cleanTitle = String(title || "").replace(/\s*\([^)]*\)\s*$/, "").trim();
            const jKey = makeJobKey(body.apply_url || "", cleanTitle, topicOrCompany);
            await env.DB.prepare(
              `INSERT INTO student_job_funnel (student_email, job_key, job_title, company, apply_url, stage, stage_rank, updated_at)
               VALUES (?, ?, ?, ?, ?, 'Assessment Taken', ?, ?)
               ON CONFLICT(student_email, job_key) DO UPDATE SET
                 stage = CASE WHEN student_job_funnel.stage_rank < excluded.stage_rank AND student_job_funnel.stage != 'Rejected' THEN excluded.stage ELSE student_job_funnel.stage END,
                 stage_rank = CASE WHEN student_job_funnel.stage_rank < excluded.stage_rank AND student_job_funnel.stage != 'Rejected' THEN excluded.stage_rank ELSE student_job_funnel.stage_rank END,
                 updated_at = excluded.updated_at`
            ).bind(auth.email.toLowerCase(), jKey, cleanTitle, topicOrCompany, String(body.apply_url || "").trim(), FUNNEL_STAGE_RANKS["Assessment Taken"], now).run();
          } catch { /* non-fatal funnel update */ }
        }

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
          id: r.id,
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

  // =========================================================================
  // STUDENT PLACEMENT FUNNEL (4.1)
  // =========================================================================
  if (path === "/api/student/funnel" && request.method === "GET") {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "student") return jsonResponse({ ok: false, error: "Student access required" }, 401);
    const counts = {
      Viewed: 0,
      "Prep Opened": 0,
      "Assessment Taken": 0,
      Applied: 0,
      Shortlisted: 0,
      Interview: 0,
      Offered: 0,
      Rejected: 0,
    };
    if (!auth.email || !isD1Enabled(env)) {
      return jsonResponse({ ok: true, counts, items: [] });
    }
    try {
      await ensureGeoTables(env);
      const stuEmail = auth.email.toLowerCase();
      const [funRes, appRes] = await Promise.all([
        env.DB.prepare("SELECT job_key, job_title, company, apply_url, stage, stage_rank, updated_at FROM student_job_funnel WHERE student_email = ? ORDER BY updated_at DESC LIMIT 200")
          .bind(stuEmail).all(),
        env.DB.prepare("SELECT status, COUNT(*) as cnt FROM student_applications WHERE LOWER(student_email) = ? GROUP BY status")
          .bind(stuEmail).all(),
      ]);
      const items = funRes.results || [];
      for (const it of items) {
        if (it.stage in counts) counts[it.stage]++;
      }
      // Ensure Applied / later stages from student_applications are reflected even for legacy rows
      let appTotal = 0;
      for (const a of appRes.results || []) {
        const st = String(a.status || "Applied");
        appTotal += Number(a.cnt || 0);
        if (st in counts && counts[st] === 0) counts[st] = Number(a.cnt || 0);
      }
      if (counts.Applied < appTotal && items.length === 0) counts.Applied = appTotal;
      return jsonResponse({ ok: true, counts, items });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }

  if (path === "/api/student/funnel" && request.method === "POST") {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "student" || !auth.email) {
      return jsonResponse({ ok: false, error: "Individual student login required." }, 401);
    }
    if (!isD1Enabled(env)) return jsonResponse({ ok: true, skipped: true });
    try {
      await ensureGeoTables(env);
      const body = await request.json();
      const stage = String(body.stage || "Viewed").trim();
      if (!(stage in FUNNEL_STAGE_RANKS)) {
        return jsonResponse({ ok: false, error: "Invalid funnel stage." }, 400);
      }
      const title = String(body.title || "").trim();
      const company = String(body.company || "").trim();
      const applyUrl = String(body.apply_url || "").trim();
      const jKey = makeJobKey(applyUrl, title, company);
      const stuEmail = auth.email.toLowerCase();
      const now = istNowStr();
      const rank = FUNNEL_STAGE_RANKS[stage];
      const force = Boolean(body.force);

      if (force) {
        await env.DB.prepare(
          `INSERT INTO student_job_funnel (student_email, job_key, job_title, company, apply_url, stage, stage_rank, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(student_email, job_key) DO UPDATE SET
             stage = excluded.stage,
             stage_rank = excluded.stage_rank,
             updated_at = excluded.updated_at`
        ).bind(stuEmail, jKey, title, company, applyUrl, stage, rank, now).run();
      } else {
        await env.DB.prepare(
          `INSERT INTO student_job_funnel (student_email, job_key, job_title, company, apply_url, stage, stage_rank, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(student_email, job_key) DO UPDATE SET
             stage = CASE WHEN student_job_funnel.stage_rank < excluded.stage_rank AND student_job_funnel.stage != 'Rejected' THEN excluded.stage ELSE student_job_funnel.stage END,
             stage_rank = CASE WHEN student_job_funnel.stage_rank < excluded.stage_rank AND student_job_funnel.stage != 'Rejected' THEN excluded.stage_rank ELSE student_job_funnel.stage_rank END,
             updated_at = excluded.updated_at`
        ).bind(stuEmail, jKey, title, company, applyUrl, stage, rank, now).run();
      }
      return jsonResponse({ ok: true, job_key: jKey, stage });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }

  if (path === "/api/student/application-status" && request.method === "POST") {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "student" || !auth.email) {
      return jsonResponse({ ok: false, error: "Individual student login required." }, 401);
    }
    if (!isD1Enabled(env)) return jsonResponse({ ok: false, error: "Cloudflare D1 is required." }, 503);
    try {
      await ensureGeoTables(env);
      const body = await request.json();
      const appId = Number(body.id || 0);
      const status = String(body.status || "").trim();
      const allowed = ["Applied", "Shortlisted", "Interview", "Offered", "Rejected"];
      if (!appId || !allowed.includes(status)) {
        return jsonResponse({ ok: false, error: "Valid application id and status are required." }, 400);
      }
      const stuEmail = auth.email.toLowerCase();
      const appRow = await env.DB.prepare(
        "SELECT id, job_title, company, apply_url FROM student_applications WHERE id = ? AND LOWER(student_email) = ? LIMIT 1"
      ).bind(appId, stuEmail).first();
      if (!appRow) {
        return jsonResponse({ ok: false, error: "Application not found." }, 404);
      }
      const now = istNowStr();
      const jKey = makeJobKey(appRow.apply_url, appRow.job_title, appRow.company);
      const rank = FUNNEL_STAGE_RANKS[status] ?? 4;
      await env.DB.batch([
        env.DB.prepare("UPDATE student_applications SET status = ? WHERE id = ?").bind(status, appId),
        env.DB.prepare(
          `INSERT INTO student_job_funnel (student_email, job_key, job_title, company, apply_url, stage, stage_rank, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(student_email, job_key) DO UPDATE SET
             stage = excluded.stage,
             stage_rank = excluded.stage_rank,
             updated_at = excluded.updated_at`
        ).bind(stuEmail, jKey, appRow.job_title || "", appRow.company || "", appRow.apply_url || "", status, rank, now),
      ]);
      return jsonResponse({ ok: true, id: appId, status });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }

  // =========================================================================
  // ADAPTIVE WEAK-TOPIC PRACTICE QUIZ (4.3) — Untimed, unscored, instant feedback
  // =========================================================================
  if (path === "/api/student/practice-weak-topics" && request.method === "POST") {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "student") return jsonResponse({ ok: false, error: "Student access required" }, 401);
    try {
      let body = {};
      try { body = await request.json(); } catch { body = {}; }
      const targetCount = Math.min(15, Math.max(5, Number(body.count) || 10));
      const requestedTopics = Array.isArray(body.topics)
        ? body.topics.map((t) => String(t || "").trim()).filter(Boolean)
        : [];

      let targetTopics = requestedTopics.slice(0, 5);
      let isWeakDetected = false;

      if (isD1Enabled(env) && !targetTopics.length && auth.email) {
        const resRes = await env.DB.prepare(
          "SELECT title, topic_or_company, assessment_type, percentage FROM assessment_results WHERE LOWER(student_email) = ? AND LOWER(COALESCE(assessment_type, '')) != 'job' ORDER BY id DESC LIMIT 100"
        ).bind(auth.email.toLowerCase()).all();
        const topicScores = new Map();
        for (const r of resRes.results || []) {
          const tName = String(r.topic_or_company || r.title || "").trim();
          if (!tName) continue;
          const pct = Number(r.percentage || 0);
          const cur = topicScores.get(tName) || { sum: 0, cnt: 0 };
          cur.sum += pct;
          cur.cnt++;
          topicScores.set(tName, cur);
        }
        const ranked = [...topicScores.entries()]
          .map(([topic, s]) => ({ topic, avg: s.sum / s.cnt }))
          .sort((a, b) => a.avg - b.avg);
        const weakOnes = ranked.filter((x) => x.avg < 60).map((x) => x.topic);
        if (weakOnes.length) {
          targetTopics = weakOnes.slice(0, 4);
          isWeakDetected = true;
        } else if (ranked.length) {
          targetTopics = ranked.slice(0, 3).map((x) => x.topic);
        }
      }

      if (!targetTopics.length) {
        targetTopics = ["Python", "SQL", "Data Analytics"];
      }

      const pool = [];
      const seenQ = new Set();
      const pushUnique = (qObj, topicLabel) => {
        if (!qObj || !qObj.q || !Array.isArray(qObj.options) || qObj.options.length !== 4) return;
        const ans = Number(qObj.answer);
        if (![0, 1, 2, 3].includes(ans)) return;
        const key = String(qObj.q).trim().toLowerCase();
        if (seenQ.has(key)) return;
        seenQ.add(key);
        pool.push({
          topic: qObj.topic || topicLabel,
          q: String(qObj.q).trim(),
          options: qObj.options.map((o) => String(o).trim()),
          answer: ans,
          explanation: String(qObj.explanation || "").trim(),
        });
      };

      // Helper: strict word-boundary + curated domain keyword matcher (100% pure single-topic practice sets)
      const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const DOMAIN_FINGERPRINTS = [
        { test: /\bsql\b|mysql|postgres|rdbms|database/i, kw: /\b(sql|select\s+\*|\bselect\b[\s\S]{0,60}\bfrom\b|select\s+distinct|insert\s+into|update\s+\w+\s+set|delete\s+from|(?:inner|left|right|full|cross|self|outer)\s+join|group\s+by|having\b|order\s+by|primary\s+key|foreign\s+key|normaliz\w*|acid\s+propert\w*|cte|common\s+table\s+expression|subquery|rdbms|mysql|postgres(?:ql)?|mssql|tsql|pl\/sql|stored\s+procedure|ddl|dml|truncat\w*|coalesce|union\s+all|database\s+(?:index|table|schema|query|transaction|normalization))\b/i },
        { test: /\bpython\b/i, kw: /\b(python|def\s+\w+|pandas|numpy|dataframe|tuple|list\s+comprehension|python\s+decorator|yield\b|pip\s+|venv|__init__|len\(|range\(|gil|pep\s*8|type\(\[\]\)|print\(|fastapi|django|flask)\b/i },
        { test: /\bexcel\b/i, kw: /\b(excel|vlookup|xlookup|hlookup|index.?match|pivot\s*table|sumifs?|countifs?|conditional\s+formatting|spreadsheet|workbook|worksheet|cell\s+[a-z]+\d+|formula\s*=|=if\(|=sum|power\s+query)\b/i },
        { test: /\bpower\s*bi\b/i, kw: /\b(power\s*bi|dax|power\s+query|slicer|calculated\s+column|star\s+schema|pbix|row[- ]?level\s+security|drill[- ]?through|power\s+pivot)\b/i },
        { test: /data\s+analy|analytics|statistics/i, kw: /\b(data\s+analy\w*|kpi|dashboard|data\s+visualization|median|standard\s+deviation|variance|correlation|outlier|hypothesis\s+test|p[- ]value|a\/b\s+test|cohort|etl|data\s+clean\w*|missing\s+values|pivot\s*table|groupby|power\s*bi|tableau|pandas|dataframe|sumifs?|vlookup|xlookup|sql\s+query|normal\s+distribution|boxplot|histogram)\b/i },
        { test: /machine\s+learning|\bml\b|deep\s+learning|\bai\b|genai/i, kw: /\b(machine\s+learning|regression|classification|overfitting|underfitting|cross[- ]?validation|random\s+forest|decision\s+tree|knn|k-means|gradient\s+descent|neural\s+network|transformer|llm|precision|recall|f1|roc|auc|confusion\s+matrix|scikit|sklearn|pytorch|tensorflow|torch\.nn|embedding|feature\s+scaling|regularization|rag|retrieval[- ]augmented)\b/i },
        { test: /\bjava\b(?!script)/i, kw: /\b(java|jvm|jdk|jre|spring\s*boot|hashmap|arraylist|hashset|abstract\s+class|synchronized|garbage\s+collect\w*|stream\s+api|generics|checked\s+exception|unchecked\s+exception|public\s+static\s+void)\b/i },
        { test: /javascript|\bjs\b|node\.?js|typescript/i, kw: /\b(javascript|typescript|ecmascript|es6|promise|async\/await|event\s+loop|closure|hoisting|prototype|const\b|let\b|var\b|===|arrow\s+function|callback|node\.js|express|npm|json\.parse|dom)\b/i },
        { test: /\breact\b/i, kw: /\b(react|jsx|usestate|useeffect|usememo|usecallback|usecontext|useref|virtual\s+dom|props|redux|reconciliation|key\s+prop)\b/i },
        { test: /\bhtml\b/i, kw: /\b(html5?|semantic|<div>|<section>|<article>|<header>|<nav>|<footer>|aria-|doctype|canvas|meta\s+tag|hyperlink|form\s+element)\b/i },
        { test: /\bcss\b/i, kw: /\b(css3?|flexbox|css\s+grid|box\s+model|z-index|specificity|media\s+query|pseudo-class|pseudo-element|selector|position:\s*(?:relative|absolute|fixed|sticky)|display:\s*flex)\b/i },
        { test: /\bgit\b/i, kw: /\b(git|commit|branch|merge|rebase|cherry-pick|stash|pull\s+request|git\s+reset|git\s+revert|staging\s+area|merge\s+conflict|git\s+clone|git\s+fetch)\b/i },
        { test: /\bcloud\b|\baws\b|\bazure\b|\bgcp\b/i, kw: /\b(aws|azure|gcp|ec2|s3|lambda|iam|vpc|rds|kubernetes|docker|container|iaas|paas|saas|load\s+balancer|auto[- ]?scaling|cloud\s+computing|serverless|cdn)\b/i },
        { test: /\bc\+\+|\bcpp\b|\bc\s+programming\b/i, kw: /\b(c\+\+|pointer|malloc|calloc|free\(|struct\b|virtual\s+function|destructor|constructor|raii|smart\s+pointer|stl|std::|namespace|header\s+file|printf|scanf)\b/i },
        { test: /\brest\b|restful|\bapi\b/i, kw: /\b(rest(?:ful)?\s*api|\bapi\b|endpoint|http\s+(?:get|post|put|patch|delete|method|status|header)|status\s+code|\b(?:200|201|204|400|401|403|404|409|429|500|502|503)\b|idempotent|stateless|cors|jwt|oauth|bearer\s+token|openapi|swagger|graphql|rate\s+limit\w*|webhook|pagination|json\s+response|request\s+body)\b/i },
        { test: /\bdsa\b|data\s+structure|algorithm/i, kw: /\b(time\s+complexity|space\s+complexity|big[- ]?o|binary\s+search|linked\s+list|fifo\s+queue|lifo|stack|hash\s*table|binary\s+tree|bst|heap|graph|dfs|bfs|dynamic\s+programming|quicksort|mergesort|recursion|two[- ]?pointer)\b/i },
      ];
      const expandTopicTerms = (topicStr) => {
        const parts = String(topicStr || "")
          .split(/[—–:,/&|]+/)
          .map((p) => p.trim().toLowerCase())
          .filter((p) => p.length >= 2 || p === "c");
        const full = String(topicStr || "").trim().toLowerCase();
        const list = full ? [full, ...parts] : parts;
        return [...new Set(list)].filter((t) => !["core", "topics", "basics", "advanced", "introduction", "intro", "fundamentals", "general", "module", "course"].includes(t));
      };
      const termEntries = targetTopics.map((t) => {
        const terms = expandTopicTerms(t);
        const regs = terms.map((term) => new RegExp(`(^|[^a-z0-9])${escapeRe(term)}([^a-z0-9]|$)`, "i"));
        const fps = DOMAIN_FINGERPRINTS.filter((d) => d.test.test(t)).map((d) => d.kw);
        return { topic: t, regs, fps };
      });
      // Always verify actual question text against the domain fingerprint when available (even if tagged or inside a sheet tab!)
      const matchStrictQuestionTopic = (qTopicRaw, qText) => {
        const tRaw = String(qTopicRaw || "").trim();
        const text = String(qText || "");
        if (!text.trim()) return null;
        for (const e of termEntries) {
          const topicTagOk = tRaw ? e.regs.some((re) => re.test(tRaw)) : true;
          if (!topicTagOk) continue;
          if (e.fps.length > 0) {
            if (e.fps.some((kw) => kw.test(text))) return e.topic;
          } else if (tRaw || e.regs.some((re) => re.test(text))) {
            return e.topic;
          }
        }
        return null;
      };

      // Fast path: draw strictly matching pure MCQs from D1 cached assessments first
      if (isD1Enabled(env)) {
        const asmRows = await env.DB.prepare(
          "SELECT subject, topic, title, questions_json FROM assessments ORDER BY rowid DESC LIMIT 200"
        ).all();
        for (const a of asmRows.results || []) {
          let qs = [];
          try {
            const parsed = JSON.parse(a.questions_json || "[]");
            qs = Array.isArray(parsed) ? parsed : [];
          } catch { continue; }

          for (const qObj of shuffleArray(qs)) {
            if (!qObj || !qObj.q) continue;
            // Match against the question stem ONLY so stray distractors in options never cause cross-topic leaks
            const matchedTopic = matchStrictQuestionTopic(qObj.topic, String(qObj.q));
            if (matchedTopic) {
              pushUnique(qObj, matchedTopic);
            }
          }
        }
      }

      // Top up strictly from matching Central MCQ Bank Sheet tabs if we still need questions
      if (pool.length < targetCount && env.GOOGLE_SERVICE_ACCOUNT_JSON) {
        try {
          const accessToken = await getGoogleAccessToken(env);
          const perTopic = Math.max(8, Math.ceil((targetCount - pool.length) / targetTopics.length) * 3);
          for (const t of targetTopics.slice(0, 3)) {
            if (pool.length >= targetCount * 2) break;
            const picked = await pickMcqsForTopic(env, t, t, Math.min(20, perTopic), accessToken, { strict: true });
            for (const qObj of picked.questions || []) {
              // Never trust tab name blindly — ALWAYS verify the question stem matches the target topic fingerprint!
              const okStrict = matchStrictQuestionTopic("", String(qObj.q || ""));
              if (okStrict) pushUnique(qObj, t);
            }
          }
        } catch { /* fall back to pure D1 pool */ }
      }

      const selected = shuffleArray(pool).slice(0, targetCount);
      return jsonResponse({
        ok: true,
        mode: "practice",
        weak_detected: isWeakDetected,
        topics: targetTopics,
        count: selected.length,
        questions: selected,
        source: pool.length > 0 ? "Adaptive Bank" : "Empty",
      });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }

  // =========================================================================
  // COMPLETED TOPICS LOG (Student Dashboard — Today + Previous Days)
  // =========================================================================
  if (path === "/api/student/completed-topics" && request.method === "GET") {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "student") return jsonResponse({ ok: false, error: "Student access required" }, 401);
    try {
      const todayStr = getIstParts().dateStr;
      const daysParam = String(url.searchParams.get("days") || "all").trim().toLowerCase();
      if (!isD1Enabled(env)) {
        return jsonResponse({ ok: true, today_date: todayStr, batch: "", counts: { today: 0, d7: 0, d15: 0, d30: 0, all: 0 }, items: [] });
      }
      await ensureGeoTables(env);
      let stuBatch = "";
      let stuDonor = "";
      if (auth.email) {
        const stuRow = await env.DB.prepare(
          "SELECT batch, donor FROM students WHERE LOWER(email) = ? LIMIT 1"
        ).bind(auth.email.toLowerCase()).first();
        stuBatch = String(stuRow?.batch || "").trim();
        stuDonor = String(stuRow?.donor || "").trim();
      }
      if (!stuBatch && !stuDonor) {
        return jsonResponse({
          ok: true,
          today_date: todayStr,
          batch: "",
          donor: "",
          counts: { today: 0, d7: 0, d15: 0, d30: 0, all: 0 },
          items: [],
        });
      }

      const bKey = stuBatch.toLowerCase();
      const dKey = stuDonor.toLowerCase();
      const [currRes, topRes, resRes, notesRes] = await Promise.all([
        (bKey
          ? env.DB.prepare(
              `SELECT id, batch_name, donor, course_name, main_topic, subtopic_name, faculty_name, covered_at, assessment_id
               FROM curriculum_subtopics
               WHERE LOWER(COALESCE(status,'')) = 'covered' AND LOWER(TRIM(batch_name)) = ?
               ORDER BY covered_at DESC LIMIT 250`
            ).bind(bKey).all()
          : env.DB.prepare(
              `SELECT id, batch_name, donor, course_name, main_topic, subtopic_name, faculty_name, covered_at, assessment_id
               FROM curriculum_subtopics
               WHERE LOWER(COALESCE(status,'')) = 'covered' AND LOWER(TRIM(donor)) = ?
               ORDER BY covered_at DESC LIMIT 250`
            ).bind(dKey).all()
        ).catch(() => ({ results: [] })),
        (bKey
          ? env.DB.prepare(
              `SELECT id, subject, topic, donor, batch, faculty_name, covered_at, assessment_id
               FROM topics
               WHERE LOWER(COALESCE(status,'')) = 'covered' AND LOWER(TRIM(batch)) = ?
               ORDER BY covered_at DESC LIMIT 100`
            ).bind(bKey).all()
          : env.DB.prepare(
              `SELECT id, subject, topic, donor, batch, faculty_name, covered_at, assessment_id
               FROM topics
               WHERE LOWER(COALESCE(status,'')) = 'covered' AND LOWER(TRIM(donor)) = ?
               ORDER BY covered_at DESC LIMIT 100`
            ).bind(dKey).all()
        ).catch(() => ({ results: [] })),
        auth.email
          ? env.DB.prepare(
              "SELECT assessment_id, score, total, percentage, status FROM assessment_results WHERE LOWER(TRIM(student_email)) = ?"
            ).bind(auth.email.toLowerCase()).all().catch(() => ({ results: [] }))
          : Promise.resolve({ results: [] }),
        (bKey
          ? env.DB.prepare(
              `SELECT id, topic_ref_id, source_type, att_date, batch_name, donor, course_name, topic_title, faculty_name, transcript_words, llm_model, file_url, folder_url, created_at, updated_at
               FROM class_notes WHERE LOWER(TRIM(batch_name)) = ? ORDER BY att_date DESC, updated_at DESC LIMIT 200`
            ).bind(bKey).all()
          : env.DB.prepare(
              `SELECT id, topic_ref_id, source_type, att_date, batch_name, donor, course_name, topic_title, faculty_name, transcript_words, llm_model, file_url, folder_url, created_at, updated_at
               FROM class_notes WHERE LOWER(TRIM(donor)) = ? ORDER BY att_date DESC, updated_at DESC LIMIT 200`
            ).bind(dKey).all()
        ).catch(() => ({ results: [] })),
      ]);

      const noteByTopicRef = new Map();
      const noteByKey = new Map();
      const matchedNoteIds = new Set();
      for (const n of notesRes.results || []) {
        const info = {
          id: n.id,
          file_url: n.file_url || "",
          folder_url: n.folder_url || "",
          transcript_words: Number(n.transcript_words || 0),
          llm_model: n.llm_model || "",
          updated_at: n.updated_at || n.created_at || "",
        };
        if (n.topic_ref_id) noteByTopicRef.set(String(n.topic_ref_id).trim(), info);
        const k = `${String(n.batch_name || "").trim().toLowerCase()}|${String(n.att_date || "").trim()}|${String(n.topic_title || "").trim().toLowerCase()}`;
        noteByKey.set(k, info);
      }

      const resultByAsm = new Map();
      for (const rs of resRes.results || []) {
        const aid = String(rs.assessment_id || "").trim();
        if (aid) {
          resultByAsm.set(aid, {
            score: Number(rs.score || 0),
            total: Number(rs.total || 0),
            percentage: Number(rs.percentage || 0),
            status: rs.status || "Completed",
          });
        }
      }

      const allItems = [];
      for (const r of currRes.results || []) {
        const coveredAt = String(r.covered_at || "").trim();
        const dateStr = /^\d{4}-\d{2}-\d{2}/.test(coveredAt) ? coveredAt.slice(0, 10) : "";
        const aid = String(r.assessment_id || "").trim();
        const note = noteByTopicRef.get(String(r.id || "").trim())
          || noteByKey.get(`${String(r.batch_name || "").trim().toLowerCase()}|${dateStr}|${String(r.subtopic_name || "").trim().toLowerCase()}`)
          || null;
        if (note) matchedNoteIds.add(note.id);
        allItems.push({
          id: r.id || "",
          source: "curriculum",
          course: r.course_name || "",
          main_topic: r.main_topic || "",
          title: r.subtopic_name || "",
          batch: r.batch_name || "",
          faculty_name: r.faculty_name || "",
          covered_at: coveredAt,
          date_str: dateStr,
          days_ago: dateStr ? istDateDiffDays(dateStr, todayStr) : null,
          assessment_id: aid,
          result: aid ? (resultByAsm.get(aid) || null) : null,
          class_note: note,
        });
      }
      for (const r of topRes.results || []) {
        const coveredAt = String(r.covered_at || "").trim();
        const dateStr = /^\d{4}-\d{2}-\d{2}/.test(coveredAt) ? coveredAt.slice(0, 10) : "";
        const aid = String(r.assessment_id || "").trim();
        const note = noteByTopicRef.get(String(r.id || "").trim())
          || noteByKey.get(`${String(r.batch || "").trim().toLowerCase()}|${dateStr}|${String(r.topic || "").trim().toLowerCase()}`)
          || null;
        if (note) matchedNoteIds.add(note.id);
        allItems.push({
          id: r.id || "",
          source: "custom",
          course: r.subject || "Custom",
          main_topic: r.subject || "Extra Session",
          title: r.topic || "",
          batch: r.batch || "",
          faculty_name: r.faculty_name || "",
          covered_at: coveredAt,
          date_str: dateStr,
          days_ago: dateStr ? istDateDiffDays(dateStr, todayStr) : null,
          assessment_id: aid,
          result: aid ? (resultByAsm.get(aid) || null) : null,
          class_note: note,
        });
      }
      // Include standalone class notes not yet attached to a covered curriculum/topic row
      for (const n of notesRes.results || []) {
        if (matchedNoteIds.has(n.id)) continue;
        const dateStr = String(n.att_date || "").slice(0, 10);
        allItems.push({
          id: n.id,
          source: "notes_only",
          course: n.course_name || "Class Session",
          main_topic: "Today's Class Notes",
          title: n.topic_title || "Class Notes",
          batch: n.batch_name || "",
          faculty_name: n.faculty_name || "",
          covered_at: n.updated_at || n.created_at || `${dateStr} 00:00:00 IST`,
          date_str: dateStr,
          days_ago: dateStr ? istDateDiffDays(dateStr, todayStr) : null,
          assessment_id: "",
          result: null,
          class_note: {
            id: n.id,
            file_url: n.file_url || "",
            folder_url: n.folder_url || "",
            transcript_words: Number(n.transcript_words || 0),
            llm_model: n.llm_model || "",
            updated_at: n.updated_at || n.created_at || "",
          },
        });
      }

      allItems.sort((a, b) => String(b.covered_at || "").localeCompare(String(a.covered_at || "")));

      const counts = {
        today: allItems.filter((x) => x.days_ago === 0).length,
        d7: allItems.filter((x) => x.days_ago !== null && x.days_ago >= 0 && x.days_ago <= 7).length,
        d15: allItems.filter((x) => x.days_ago !== null && x.days_ago >= 0 && x.days_ago <= 15).length,
        d30: allItems.filter((x) => x.days_ago !== null && x.days_ago >= 0 && x.days_ago <= 30).length,
        all: allItems.length,
      };

      const filtered = allItems.filter((x) => {
        if (daysParam === "today" || daysParam === "0") return x.days_ago === 0;
        if (daysParam === "7") return x.days_ago !== null && x.days_ago >= 0 && x.days_ago <= 7;
        if (daysParam === "15") return x.days_ago !== null && x.days_ago >= 0 && x.days_ago <= 15;
        if (daysParam === "30") return x.days_ago !== null && x.days_ago >= 0 && x.days_ago <= 30;
        return true;
      });

      return jsonResponse({
        ok: true,
        today_date: todayStr,
        batch: stuBatch,
        donor: stuDonor,
        counts,
        items: filtered.slice(0, 300),
      });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }

  // =========================================================================
  // CLASS NOTES DETAIL VIEWER (Student / Faculty / Admin)
  // =========================================================================
  if (path === "/api/class-notes/detail" && request.method === "GET") {
    const auth = await resolveAuth(request, env);
    if (!["student", "faculty", "admin"].includes(auth.role)) {
      return jsonResponse({ ok: false, error: "Authentication required" }, 401);
    }
    if (!isD1Enabled(env)) return jsonResponse({ ok: false, error: "Cloudflare D1 is required." }, 503);
    try {
      await ensureGeoTables(env);
      const id = String(url.searchParams.get("id") || "").trim();
      if (!id) return jsonResponse({ ok: false, error: "Missing note id." }, 400);
      const note = await env.DB.prepare(
        `SELECT id, topic_ref_id, source_type, att_date, batch_name, donor, course_name, topic_title, faculty_name, transcript_words, notes_markdown, llm_model, llm_provider, file_url, folder_url, created_at, updated_at
         FROM class_notes WHERE id = ? LIMIT 1`
      ).bind(id).first();
      if (!note) return jsonResponse({ ok: false, error: "Class notes not found." }, 404);
      // Enforce batch isolation for students
      if (auth.role === "student" && auth.email) {
        const stu = await env.DB.prepare("SELECT batch, donor FROM students WHERE LOWER(TRIM(email)) = ? LIMIT 1").bind(auth.email.toLowerCase()).first();
        const sb = String(stu?.batch || "").trim().toLowerCase();
        const sd = String(stu?.donor || "").trim().toLowerCase();
        const nb = String(note.batch_name || "").trim().toLowerCase();
        const nd = String(note.donor || "").trim().toLowerCase();
        if (sb && nb && sb !== nb) {
          return jsonResponse({ ok: false, error: "These class notes belong to a different batch." }, 403);
        }
        if (!sb && sd && nd && sd !== nd) {
          return jsonResponse({ ok: false, error: "These class notes belong to a different program." }, 403);
        }
      }
      return jsonResponse({ ok: true, note });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }

  // =========================================================================
  // STUDENT: CUSTOM PROJECT / FILE-UPLOAD ASSESSMENTS
  // =========================================================================
  if (path === "/api/student/custom-assessments" && request.method === "GET") {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "student" && auth.role !== "admin") {
      return jsonResponse({ ok: false, error: "Student access required" }, 401);
    }
    if (!isD1Enabled(env)) return jsonResponse({ ok: false, error: "Cloudflare D1 is required." }, 503);
    try {
      await ensureGeoTables(env);
      const stuEmail = String(auth.email || "").trim().toLowerCase();
      let stuBatch = "";
      let stuDonor = "";
      if (stuEmail) {
        const stu = await env.DB.prepare("SELECT batch, donor FROM students WHERE LOWER(TRIM(email)) = ? LIMIT 1").bind(stuEmail).first();
        stuBatch = String(stu?.batch || "").trim();
        stuDonor = String(stu?.donor || "").trim();
      }
      const bKey = stuBatch.toLowerCase();
      const dKey = stuDonor.toLowerCase();

      const [asmRes, subRes] = await Promise.all([
        (auth.role === "admin"
          ? env.DB.prepare("SELECT * FROM custom_assessments ORDER BY created_at DESC LIMIT 100").all()
          : bKey
            ? env.DB.prepare("SELECT * FROM custom_assessments WHERE LOWER(TRIM(batch_name)) = ? ORDER BY created_at DESC LIMIT 100").bind(bKey).all()
            : dKey
              ? env.DB.prepare("SELECT * FROM custom_assessments WHERE LOWER(TRIM(donor)) = ? ORDER BY created_at DESC LIMIT 100").bind(dKey).all()
              : Promise.resolve({ results: [] })
        ).catch(() => ({ results: [] })),
        stuEmail
          ? env.DB.prepare("SELECT * FROM custom_assessment_submissions WHERE LOWER(TRIM(student_email)) = ?").bind(stuEmail).all().catch(() => ({ results: [] }))
          : Promise.resolve({ results: [] }),
      ]);

      const subByAsm = new Map();
      for (const s of subRes.results || []) {
        subByAsm.set(String(s.assessment_id || ""), s);
      }

      const assessments = (asmRes.results || []).map((a) => ({
        ...a,
        submission: subByAsm.get(String(a.id || "")) || null,
      }));
      return jsonResponse({ ok: true, batch: stuBatch, assessments });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }

  if (path === "/api/student/custom-assessments/submit" && request.method === "POST") {
    const auth = await resolveAuth(request, env);
    if (auth.role !== "student") {
      return jsonResponse({ ok: false, error: "Student access required" }, 401);
    }
    if (!isD1Enabled(env)) return jsonResponse({ ok: false, error: "Cloudflare D1 is required." }, 503);
    try {
      await ensureGeoTables(env);
      const body = await request.json();
      const assessmentId = String(body.assessment_id || "").trim();
      const fileNameRaw = String(body.file_name || "").trim().slice(0, 140);
      const mimeType = String(body.mime_type || "application/octet-stream").trim().slice(0, 120);
      const base64Data = String(body.base64 || "").replace(/^data:[^;]+;base64,/, "").trim();
      const externalUrlRaw = String(body.external_url || "").trim().slice(0, 500);
      const studentNote = String(body.student_note || "").trim().slice(0, 1000);

      if (!assessmentId) return jsonResponse({ ok: false, error: "Missing assessment_id." }, 400);
      if (externalUrlRaw && !/^https?:\/\//i.test(externalUrlRaw)) {
        return jsonResponse({ ok: false, error: "External link must start with http:// or https://." }, 400);
      }
      if (!base64Data && !externalUrlRaw) {
        return jsonResponse({ ok: false, error: "Please upload a file (.zip, .pdf, .doc, etc.) or provide a valid project link." }, 400);
      }
      if (base64Data.length > 11_500_000) {
        return jsonResponse({ ok: false, error: "File is too large (max 8 MB). Upload large projects to Google Drive/GitHub and paste the link instead." }, 400);
      }

      const asm = await env.DB.prepare("SELECT * FROM custom_assessments WHERE id = ? LIMIT 1").bind(assessmentId).first();
      if (!asm) return jsonResponse({ ok: false, error: "Custom assessment not found." }, 404);

      const stuEmail = String(auth.email || "").trim().toLowerCase();
      if (!stuEmail) return jsonResponse({ ok: false, error: "Please sign in with your personal student account to submit." }, 401);
      const stu = await env.DB.prepare("SELECT name, batch, donor FROM students WHERE LOWER(TRIM(email)) = ? LIMIT 1").bind(stuEmail).first();
      const stuBatch = String(stu?.batch || "").trim();
      const stuDonor = String(stu?.donor || "").trim();
      const stuName = String(stu?.name || stuEmail.split("@")[0]).trim();

      if (stuBatch && asm.batch_name && stuBatch.toLowerCase() !== String(asm.batch_name).trim().toLowerCase()) {
        return jsonResponse({ ok: false, error: "This assessment belongs to a different batch." }, 403);
      }
      if (!stuBatch && stuDonor && asm.donor && stuDonor.toLowerCase() !== String(asm.donor).trim().toLowerCase()) {
        return jsonResponse({ ok: false, error: "This assessment belongs to a different program." }, 403);
      }

      let fileId = "";
      let fileUrl = "";
      let fileSize = 0;
      let cleanFileName = fileNameRaw ? fileNameRaw.replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 100) : "";

      if (base64Data) {
        fileSize = Math.floor((base64Data.length * 3) / 4);
        if (!cleanFileName) cleanFileName = `submission_${Date.now()}.bin`;
        const webappUrl = (env.NEW_DRIVE_WEBAPP_URL || DEFAULT_WEBAPP_URL).trim();
        const folderId = (env.CUSTOM_ASSESSMENT_FOLDER_ID || env.PROOF_FOLDER_ID || DEFAULT_PROOF_FOLDER_ID).trim();
        const safeAsm = String(asm.title || "Assessment").replace(/[^a-zA-Z0-9]+/g, "_").slice(0, 36);
        const safeStu = stuName.replace(/[^a-zA-Z0-9]+/g, "_").slice(0, 28);
        const uploadName = `${safeAsm}_${safeStu}_${cleanFileName}`;
        const upRes = await fetch(webappUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "upload_proof",
            folderId,
            company: `Assessments_${String(asm.batch_name || "General").replace(/[^a-zA-Z0-9]+/g, "_").slice(0, 28)}`,
            title: safeAsm,
            fileName: uploadName,
            mimeType,
            base64: base64Data,
          }),
        });
        const upData = await upRes.json().catch(() => ({}));
        if (!upRes.ok || !upData.ok || !upData.file_url) {
          return jsonResponse({ ok: false, error: upData.error || `Google Drive upload failed (HTTP ${upRes.status}).` }, 502);
        }
        fileId = upData.file_id || "";
        fileUrl = upData.file_url;
        cleanFileName = uploadName;
      }

      const existing = await env.DB.prepare(
        "SELECT id, file_id, file_url, file_name, mime_type, file_size FROM custom_assessment_submissions WHERE assessment_id = ? AND LOWER(TRIM(student_email)) = ? LIMIT 1"
      ).bind(assessmentId, stuEmail).first();
      const subId = existing?.id || makeId("CSUB");
      const now = istNowStr();
      const maxScore = Number(asm.max_score || 100);

      if (existing?.id) {
        await env.DB.prepare(
          `UPDATE custom_assessment_submissions
           SET student_name=?, batch_name=?, file_name=?, mime_type=?, file_size=?, file_id=?, file_url=?, external_url=?, student_note=?,
               status='Submitted', max_score=?, submitted_at=?, updated_at=?
           WHERE id=?`
        ).bind(
          stuName, stuBatch || asm.batch_name || "",
          fileUrl ? cleanFileName : (existing.file_name || ""),
          fileUrl ? mimeType : (existing.mime_type || ""),
          fileUrl ? fileSize : Number(existing.file_size || 0),
          fileUrl ? fileId : (existing.file_id || ""),
          fileUrl || (existing.file_url || ""),
          externalUrlRaw, studentNote, maxScore, now, now,
          subId
        ).run();
      } else {
        await env.DB.prepare(
          `INSERT INTO custom_assessment_submissions
           (id, assessment_id, student_email, student_name, batch_name, file_name, mime_type, file_size, file_id, file_url, external_url, student_note, status, max_score, submitted_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Submitted', ?, ?, ?)`
        ).bind(
          subId, assessmentId, stuEmail, stuName, stuBatch || asm.batch_name || "",
          cleanFileName, mimeType, fileSize, fileId, fileUrl, externalUrlRaw, studentNote, maxScore, now, now
        ).run();
      }

      return jsonResponse({
        ok: true,
        id: subId,
        status: "Submitted",
        file_url: fileUrl || existing?.file_url || "",
        external_url: externalUrlRaw,
        submitted_at: now,
        message: "Submission uploaded successfully! Your trainer will review it shortly.",
      });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }

  return null;
}
