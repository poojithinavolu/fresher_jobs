import { SEVENTY_TWO_HOURS_MS, jsonResponse, parseJobTimestampMs, makeJobKey, computeJobMatch } from "../lib/config.js";
import { resolveAuth, resolveRole, githubHeaders } from "../lib/auth.js";
import { fetchGithubJsonFile } from "../lib/sheets.js";
import { isD1Enabled, ensureGeoTables } from "../lib/db.js";
import { buildHotTopicDetail, getSampleSubtopics } from "../lib/hot_topics_map.js";

export async function handleHrRoutes(context, url, path, cfg) {
  const { request, env } = context;
  const { owner, repo, workflow, studentSheetId } = cfg;

  if (path === "/api/status" && request.method === "GET") {
    const role = await resolveRole(request, env);
    if (role !== "hr") {
      return jsonResponse({ ok: false, error: "Unauthorized (HR access required)" }, 401);
    }
    const statusCacheKey = new Request(`https://cache.quantum.internal/gh-status/${owner}/${repo}`);
    const fetchRuns = async () => {
      const ghUrl = `https://api.github.com/repos/${owner}/${repo}/actions/runs?per_page=5`;
      const res = await fetch(ghUrl, { headers: githubHeaders(env) });
      const data = await res.json();
      if (!res.ok) return { error: data.message || "GitHub API error", status: res.status };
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
      try {
        if (typeof caches !== "undefined" && caches.default) {
          await caches.default.put(
            statusCacheKey,
            new Response(JSON.stringify({ _cachedAt: Date.now(), runs }), {
              headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=120" },
            })
          );
        }
      } catch { /* ignore */ }
      return { runs };
    };
    try {
      if (typeof caches !== "undefined" && caches.default) {
        const hit = await caches.default.match(statusCacheKey);
        if (hit) {
          const parsed = await hit.json();
          const ageMs = Date.now() - Number(parsed._cachedAt || 0);
          if (ageMs > 20000 && typeof context.waitUntil === "function") {
            context.waitUntil(fetchRuns().catch(() => {}));
          }
          return jsonResponse({ ok: true, runs: parsed.runs || [] });
        }
      }
    } catch { /* miss */ }
    const fresh = await fetchRuns();
    if (fresh.error) return jsonResponse({ ok: false, error: fresh.error }, fresh.status || 500);
    return jsonResponse({ ok: true, runs: fresh.runs });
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
    const auth = await resolveAuth(request, env);
    const role = auth.role;
    if (!role) {
      return jsonResponse({ ok: false, error: "Unauthorized" }, 401);
    }

    const isStudentView = role === "student" || url.searchParams.get("scope") === "student";
    let fileRes = await fetchGithubJsonFile(
      owner,
      repo,
      isStudentView ? ".github/student_jobs.json" : ".github/latest_jobs.json",
      env,
      60,
      context,
      3600
    );
    if (isStudentView && fileRes.notFound) {
      fileRes = await fetchGithubJsonFile(owner, repo, ".github/latest_jobs.json", env, 60, context, 3600);
    }

    if (fileRes.notFound) {
      return jsonResponse({ ok: true, role, updated_at: null, count: 0, jobs: [] });
    }
    if (fileRes.error) {
      return jsonResponse({ ok: false, error: fileRes.error }, fileRes.status || 500);
    }

    const rawJobs = Array.isArray(fileRes.data.jobs) ? fileRes.data.jobs : [];

    if (isStudentView) {
      let stuProfile = null;
      const funnelMap = new Map();
      if (role === "student" && auth.email && isD1Enabled(env)) {
        try {
          await ensureGeoTables(env);
          const stuEmail = auth.email.toLowerCase();
          const [profRow, funRes] = await Promise.all([
            env.DB.prepare("SELECT skills, stream, location FROM students WHERE LOWER(email) = ? LIMIT 1").bind(stuEmail).first(),
            env.DB.prepare("SELECT job_key, stage FROM student_job_funnel WHERE student_email = ?").bind(stuEmail).all().catch(() => ({ results: [] })),
          ]);
          stuProfile = profRow || null;
          for (const f of funRes.results || []) {
            if (f.job_key && f.stage) funnelMap.set(f.job_key, f.stage);
          }
        } catch {
          // non-fatal enrichment
        }
      }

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
        .map((j) => {
          const jKey = makeJobKey(j.apply_url, j.title, j.company);
          const match = computeJobMatch(stuProfile, j);
          return {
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
            match_score: match.match_score,
            matched_skills: match.matched_skills,
            missing_skills: match.missing_skills,
            location_match: match.location_match,
            funnel_stage: funnelMap.get(jKey) || "",
          };
        });

      return jsonResponse({
        ok: true,
        role,
        has_profile_match: Boolean(stuProfile && (stuProfile.skills || stuProfile.location)),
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
  // PHASE 3: HOT INTERVIEW TOPICS (Aggregated from latest_jobs.json)
  // =========================================================================
  if (path === "/api/hot-topics" && request.method === "GET") {
    const role = await resolveRole(request, env);
    if (!role) return jsonResponse({ ok: false, error: "Unauthorized" }, 401);
    const fileRes = await fetchGithubJsonFile(owner, repo, ".github/latest_jobs.json", env, 60, context, 3600);
    if (fileRes.notFound) {
      return jsonResponse({ ok: true, total_jobs: 0, updated_at: null, hot_skills: [], top_categories: [] });
    }
    if (fileRes.error) {
      return jsonResponse({ ok: false, error: fileRes.error }, fileRes.status || 500);
    }
    const htStamp = encodeURIComponent(String(fileRes.data.updated_at || "0"));
    const htCacheKey = new Request(`https://cache.quantum.internal/hot-topics/${htStamp}`);
    try {
      if (typeof caches !== "undefined" && caches.default) {
        const hit = await caches.default.match(htCacheKey);
        if (hit) {
          return new Response(hit.body, { headers: { "Content-Type": "application/json", "Cache-Control": "private, max-age=60" } });
        }
      }
    } catch { /* compute */ }

    const jobs = Array.isArray(fileRes.data.jobs) ? fileRes.data.jobs : [];
    const ALIAS_MAP = {
      react: "React", "react.js": "React", reactjs: "React",
      node: "Node.js", "node.js": "Node.js", nodejs: "Node.js",
      js: "JavaScript", javascript: "JavaScript",
      ts: "TypeScript", typescript: "TypeScript",
      python: "Python", py: "Python",
      sql: "SQL", "sql server": "SQL Server", mssql: "SQL Server",
      mysql: "MySQL", postgres: "PostgreSQL", postgresql: "PostgreSQL",
      "power bi": "Power BI", powerbi: "Power BI", "ms power bi": "Power BI",
      tableau: "Tableau", tablue: "Tableau", "tableau desktop": "Tableau",
      excel: "Excel", "ms excel": "Excel", "advanced excel": "Excel",
      aws: "AWS", "amazon web services": "AWS",
      azure: "Azure", "microsoft azure": "Azure",
      gcp: "GCP", "google cloud": "GCP",
      ml: "Machine Learning", "machine learning": "Machine Learning",
      ai: "AI / GenAI", "artificial intelligence": "AI / GenAI", genai: "AI / GenAI", "generative ai": "AI / GenAI", llm: "AI / GenAI", llms: "AI / GenAI",
      "deep learning": "Deep Learning", dl: "Deep Learning",
      nlp: "NLP", "natural language processing": "NLP",
      "rest api": "REST APIs", "rest apis": "REST APIs", restful: "REST APIs", api: "REST APIs",
      dsa: "DSA", "data structures": "DSA", "data structures & algorithms": "DSA",
      git: "Git", github: "Git",
      docker: "Docker", kubernetes: "Kubernetes", k8s: "Kubernetes",
      "c#": "C# / .NET", ".net": "C# / .NET", "c# .net": "C# / .NET", dotnet: "C# / .NET", "asp.net": "C# / .NET",
      java: "Java", "core java": "Java", "spring boot": "Spring Boot", springboot: "Spring Boot",
      "c++": "C++", cpp: "C++", c: "C Programming", "c programming": "C Programming",
      html: "HTML", html5: "HTML", css: "CSS", css3: "CSS",
      angular: "Angular", vue: "Vue.js", "vue.js": "Vue.js",
      mongodb: "MongoDB", mongo: "MongoDB",
      django: "Django", flask: "Flask", fastapi: "FastAPI",
      tensorflow: "TensorFlow", pytorch: "PyTorch", "scikit-learn": "scikit-learn", sklearn: "scikit-learn",
      pandas: "Pandas", numpy: "NumPy",
      "data visualization": "Data Visualization", "data analysis": "Data Analysis", "data analytics": "Data Analytics",
      selenium: "Selenium", testing: "Software Testing", "manual testing": "Software Testing", "automation testing": "Automation Testing",
      "cyber security": "Cybersecurity", cybersecurity: "Cybersecurity",
      communication: "Communication", "problem solving": "Problem Solving", "analytical skills": "Analytical Skills",
      "stakeholder management": "Stakeholder Management", "business analysis": "Business Analysis",
      "financial analysis": "Financial Analysis",
    };

    const STOP = new Set(["and", "or", "with", "in", "of", "for", "to", "a", "an", "the", "good", "strong", "knowledge", "experience", "basic", "skills", "tools", "etc", "n/a", "none", "-"]);
    const skillStats = new Map();
    const catStats = new Map();

    for (const j of jobs) {
      const comp = String(j.company || "").trim();
      const cat = String(j.tech_category || "").trim();
      if (cat) {
        catStats.set(cat, (catStats.get(cat) || 0) + 1);
      }
      const raw = String(j.required_skills || "").trim();
      if (!raw) continue;
      const seenInJob = new Set();
      for (const part of raw.split(/[,;|/•\n]+/)) {
        const cleaned = part.trim().replace(/^[•\-–*\s]+|[.\s]+$/g, "");
        if (!cleaned || cleaned.length > 36) continue;
        const low = cleaned.toLowerCase();
        if (STOP.has(low) || (cleaned.length < 2 && low !== "c")) continue;
        const canonical = ALIAS_MAP[low] || cleaned;
        const key = canonical.toLowerCase();
        if (seenInJob.has(key)) continue;
        seenInJob.add(key);
        if (!skillStats.has(key)) {
          skillStats.set(key, { name: canonical, count: 0, companies: new Set(), categories: new Set() });
        }
        const entry = skillStats.get(key);
        entry.count++;
        if (comp && entry.companies.size < 5) entry.companies.add(comp);
        if (cat && entry.categories.size < 3) entry.categories.add(cat);
      }
    }

    const total = Math.max(1, jobs.length);
    const hotSkills = [...skillStats.values()]
      .sort((a, b) => b.count - a.count)
      .slice(0, 18)
      .map((s) => ({
        name: s.name,
        count: s.count,
        pct: Math.round((s.count / total) * 100),
        companies: [...s.companies].slice(0, 3),
        categories: [...s.categories].slice(0, 2),
        sample_subtopics: getSampleSubtopics(s.name, 3),
      }));

    const topCategories = [...catStats.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([name, count]) => ({ name, count, pct: Math.round((count / total) * 100) }));

    const htPayload = {
      ok: true,
      total_jobs: jobs.length,
      updated_at: fileRes.data.updated_at || null,
      hot_skills: hotSkills,
      extra_session_picks: hotSkills.slice(0, 5),
      top_categories: topCategories,
    };
    const htJson = JSON.stringify(htPayload);
    try {
      if (typeof caches !== "undefined" && caches.default) {
        await caches.default.put(
          htCacheKey,
          new Response(htJson, { headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=3600" } })
        );
      }
    } catch { /* non-fatal */ }
    return new Response(htJson, { headers: { "Content-Type": "application/json", "Cache-Control": "private, max-age=60" } });
  }

  // =========================================================================
  // HOT TOPIC DRILL-DOWN BY JOB ROLE & SUBTOPICS
  // =========================================================================
  if (path === "/api/hot-topics/detail" && request.method === "GET") {
    const role = await resolveRole(request, env);
    if (!role) return jsonResponse({ ok: false, error: "Unauthorized" }, 401);
    const skill = String(url.searchParams.get("skill") || "").trim();
    if (!skill) return jsonResponse({ ok: false, error: "skill parameter required" }, 400);
    const fileRes = await fetchGithubJsonFile(owner, repo, ".github/latest_jobs.json", env, 60, context, 3600);
    const jobs = Array.isArray(fileRes.data?.jobs) ? fileRes.data.jobs : [];
    const htStamp = encodeURIComponent(String(fileRes.data?.updated_at || "0"));
    const detKey = new Request(`https://cache.quantum.internal/hot-topic-detail/${htStamp}/${encodeURIComponent(skill.toLowerCase())}`);
    try {
      if (typeof caches !== "undefined" && caches.default) {
        const hit = await caches.default.match(detKey);
        if (hit) return new Response(hit.body, { headers: { "Content-Type": "application/json", "Cache-Control": "private, max-age=60" } });
      }
    } catch { /* compute */ }
    const detail = buildHotTopicDetail(skill, jobs);
    const detJson = JSON.stringify({ ok: true, ...detail });
    try {
      if (typeof caches !== "undefined" && caches.default) {
        await caches.default.put(
          detKey,
          new Response(detJson, { headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=3600" } })
        );
      }
    } catch { /* non-fatal */ }
    return new Response(detJson, { headers: { "Content-Type": "application/json", "Cache-Control": "private, max-age=60" } });
  }

  // =========================================================================
  // ADMIN ENDPOINTS (Donors, Batches, Batch-wise Students, Faculty, Topics)
  // =========================================================================


  return null;
}
