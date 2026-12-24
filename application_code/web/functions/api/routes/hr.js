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

export async function handleHrRoutes(context, url, path, cfg) {
  const { request, env } = context;
  const { owner, repo, workflow, studentSheetId } = cfg;

  if (path === "/api/status" && request.method === "GET") {
    const role = await resolveRole(request, env);
    if (role !== "hr") {
      return jsonResponse({ ok: false, error: "Unauthorized (HR access required)" }, 401);
    }
    const ghUrl = `https://api.github.com/repos/${owner}/${repo}/actions/runs?per_page=5`;
    const res = await fetch(ghUrl, { headers: githubHeaders(env) });
    const data = await res.json();
    if (!res.ok) {
      return jsonResponse({ ok: false, error: data.message || "GitHub API error" }, res.status);
    }
    const runs = (data.workflow_runs || []).map((r) => ({
      id: r.id,
      run_number: r.run_number,
      name: r.name,
      status: r.status,
      conclusion: r.conclusion,
      event: r.event,
      created_at: r.created_at,
      updated_at: r.updated_at,
      html_url: r.html_url,
    }));
    return jsonResponse({ ok: true, runs });
  }

  if (path === "/api/trigger" && request.method === "POST") {
    let body = {};
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ ok: false, error: "Invalid JSON body" }, 400);
    }
    const role = await resolveRole(request, env, body.passcode);
    if (role !== "hr") {
      return jsonResponse({ ok: false, error: "Unauthorized (HR access required)" }, 401);
    }

    const rawHours = String(body.lookback_hours || body.hours_old || "24");
    const lookback = ["24", "48", "72"].includes(rawHours) ? rawHours : "24";
    const sendAlertsRaw = body.send_alerts;
    const docsRaw = body.with_interview_docs !== undefined ? body.with_interview_docs : body.generate_interview_docs;

    const inputs = {
      lookback_hours: lookback,
      locations: String(body.locations || body.cities || "Mumbai, Pune, Hyderabad, Bangalore").trim(),
      roles: String(body.roles || "").trim(),
      keywords: String(body.keywords || "").trim(),
      sites: String(body.sites || "freshersdunia, campusdrive, naukri, indeed, linkedin, monsterindia").trim(),
      results_limit: String(body.results_limit || body.results_wanted || "25").trim() || "25",
      send_alerts: sendAlertsRaw === false || sendAlertsRaw === "false" ? "false" : "true",
      with_interview_docs: docsRaw === false || docsRaw === "false" ? "false" : "true",
    };

    const ghUrl = `https://api.github.com/repos/${owner}/${repo}/actions/workflows/${workflow}/dispatches`;
    const res = await fetch(ghUrl, {
      method: "POST",
      headers: githubHeaders(env),
      body: JSON.stringify({ ref: "main", inputs }),
    });

    if (res.status === 204) {
      return jsonResponse({
        ok: true,
        message: "Job scrape dispatched! Live progress is shown below.",
        inputs,
      });
    }

    const errText = await res.text();
    return jsonResponse(
      { ok: false, error: `GitHub API returned ${res.status}: ${errText}` },
      res.status
    );
  }

  if (path === "/api/cancel" && request.method === "POST") {
    let body = {};
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ ok: false, error: "Invalid JSON body" }, 400);
    }
    const role = await resolveRole(request, env, body.passcode);
    if (role !== "hr") {
      return jsonResponse({ ok: false, error: "Unauthorized (HR access required)" }, 401);
    }
    const runId = Number(body.run_id);
    if (!runId) {
      return jsonResponse({ ok: false, error: "Missing run_id" }, 400);
    }
    const ghUrl = `https://api.github.com/repos/${owner}/${repo}/actions/runs/${runId}/cancel`;
    const res = await fetch(ghUrl, { method: "POST", headers: githubHeaders(env) });
    return jsonResponse({ ok: res.ok, status: res.status }, res.ok ? 200 : res.status);
  }


  if (path === "/api/jobs" && request.method === "GET") {
    const role = await resolveRole(request, env);
    if (!role) {
      return jsonResponse({ ok: false, error: "Unauthorized" }, 401);
    }

    const isStudentView = role === "student" || url.searchParams.get("scope") === "student";
    let fileRes = await fetchGithubJsonFile(
      owner,
      repo,
      isStudentView ? ".github/student_jobs.json" : ".github/latest_jobs.json",
      env
    );
    if (isStudentView && fileRes.notFound) {
      fileRes = await fetchGithubJsonFile(owner, repo, ".github/latest_jobs.json", env);
    }

    if (fileRes.notFound) {
      return jsonResponse({ ok: true, role, updated_at: null, count: 0, jobs: [] });
    }
    if (fileRes.error) {
      return jsonResponse({ ok: false, error: fileRes.error }, fileRes.status || 500);
    }

    const rawJobs = Array.isArray(fileRes.data.jobs) ? fileRes.data.jobs : [];

    if (isStudentView) {
      const nowMs = Date.now();
      const freshJobs = rawJobs
        .filter((j) => {
          const ts = parseJobTimestampMs(j);
          return ts > 0 && nowMs - ts <= SEVENTY_TWO_HOURS_MS;
        })
        .sort((a, b) => {
          const newDiff = (b.is_new ? 1 : 0) - (a.is_new ? 1 : 0);
          if (newDiff !== 0) return newDiff;
          return parseJobTimestampMs(b) - parseJobTimestampMs(a);
        })
        .map((j) => ({
          is_new: Boolean(j.is_new),
          title: j.title || "",
          company: j.company || "",
          location: j.location || "",
          tech_category: j.tech_category || "",
          site: j.site || "",
          date_posted: j.date_posted || "",
          uploaded_at: j.uploaded_at || "",
          experience_range: j.experience_range || "Fresher",
          salary: j.salary || "",
          required_skills: j.required_skills || "",
          apply_url: j.apply_url || "",
          prep_url: j.prep_url || "",
          applicant_sheet_id: j.applicant_sheet_id || "",
          applicant_sheet_url: j.applicant_sheet_url || "",
          has_assessment: Boolean(j.has_assessment),
        }));

      return jsonResponse({
        ok: true,
        role,
        updated_at: fileRes.data.updated_at || null,
        count: freshJobs.length,
        jobs: freshJobs,
      });
    }

    return jsonResponse({
      ok: true,
      role,
      updated_at: fileRes.data.updated_at || null,
      count: rawJobs.length,
      jobs: rawJobs,
    });
  }

  // =========================================================================
  // ADMIN ENDPOINTS (Donors, Batches, Batch-wise Students, Faculty, Topics)
  // =========================================================================


  return null;
}
