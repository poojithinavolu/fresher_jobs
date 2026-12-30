const STORAGE_PASS_KEY = "ql_portal_token";
const STORAGE_ROLE_KEY = "ql_portal_role";
const STORAGE_USER_KEY = "ql_portal_user";

const DEFAULT_CITIES = ["Bangalore", "Hyderabad", "Pune", "Mumbai", "Chennai", "Delhi NCR", "Gurgaon", "Noida", "Kolkata", "Remote"];
const DEFAULT_ROLES = ["Software Developer", "Data Analyst", "Python Developer", "Java Developer", "Business Analyst", "Cloud / DevOps", "QA / Testing", "AI / ML"];
const DEFAULT_SITES = ["indeed", "linkedin", "naukri", "glassdoor", "google", "freshersdunia", "campusdrive", "monsterindia"];

let portalConfig = {
  projects: ["BNP Paribas", "ITC Infotech", "Nasscom FSP", "Adobe", "Principal Global"],
  graduation_years: ["2024", "2025", "2026", "2027"],
  experience_types: ["Fresher", "Experienced"],
};

let studentJobsCache = [];
let studentAssessmentsCache = [];
let hrJobsCache = [];
let adminCache = { batches: [], faculty: [], topics: [], students: [] };
let facultyBatchesCache = [];
let activeAssessmentCtx = null;

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function escJs(s) {
  return String(s ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/'/g, "\\'")
    .replace(/"/g, "&quot;")
    .replace(/\r?\n/g, " ")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function readAuthStore(key) {
  try {
    const val = localStorage.getItem(key);
    if (val) return val;
    const legacy = sessionStorage.getItem(key);
    if (legacy) {
      localStorage.setItem(key, legacy);
      return legacy;
    }
  } catch { /* ignore */ }
  return "";
}

function saveAuthSession(token, role, userObj) {
  try {
    localStorage.setItem(STORAGE_PASS_KEY, token || "");
    localStorage.setItem(STORAGE_ROLE_KEY, role || "");
    localStorage.setItem(STORAGE_USER_KEY, JSON.stringify(userObj || {}));
    sessionStorage.setItem(STORAGE_PASS_KEY, token || "");
    sessionStorage.setItem(STORAGE_ROLE_KEY, role || "");
    sessionStorage.setItem(STORAGE_USER_KEY, JSON.stringify(userObj || {}));
  } catch { /* ignore */ }
}

function clearAuthSession() {
  try {
    [STORAGE_PASS_KEY, STORAGE_ROLE_KEY, STORAGE_USER_KEY].forEach((k) => {
      localStorage.removeItem(k);
      sessionStorage.removeItem(k);
    });
  } catch { /* ignore */ }
}

function getToken() { return readAuthStore(STORAGE_PASS_KEY); }
function getRole() { return readAuthStore(STORAGE_ROLE_KEY); }
function getUser() {
  try { return JSON.parse(readAuthStore(STORAGE_USER_KEY) || "null"); } catch { return null; }
}

async function apiFetch(path, opts = {}) {
  const headers = { ...(opts.headers || {}), "X-Portal-Passcode": getToken() };
  if (opts.body && !headers["Content-Type"]) headers["Content-Type"] = "application/json";
  const res = await fetch(path, { ...opts, headers });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && getToken() && path !== "/api/auth") {
    // Token genuinely expired or revoked — never auto-logout on transient network errors
    const errMsg = String(data.error || "");
    if (/unauthorized|session|expired|invalid.*token/i.test(errMsg) && typeof logout === "function") {
      logout("Your session expired. Please sign in again.");
    }
  }
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function showAlert(id, msg, isErr = false) {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = msg;
  el.className = `alert show ${isErr ? "alert-err" : "alert-ok"}`;
}
function clearAlert(id) {
  const el = document.getElementById(id);
  if (el) el.className = "alert";
}

function togglePass(inputId, btn) {
  const el = document.getElementById(inputId);
  if (!el) return;
  el.type = el.type === "password" ? "text" : "password";
  if (btn) btn.textContent = el.type === "password" ? "👁" : "🙈";
}

const _lazyLoadedUrls = new Set();
function loadCssOnce(href) {
  if (_lazyLoadedUrls.has(href)) return;
  _lazyLoadedUrls.add(href);
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = href;
  document.head.appendChild(link);
}
function loadScriptOnce(src) {
  if (_lazyLoadedUrls.has(src)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src;
    s.async = true;
    s.onload = () => { _lazyLoadedUrls.add(src); resolve(); };
    s.onerror = () => reject(new Error(`Failed to load ${src}`));
    document.head.appendChild(s);
  });
}

async function loadHotTopics(prefix, isFaculty = false) {
  const bodyEl = document.getElementById(`${prefix}HotTopicsBody`);
  const metaEl = document.getElementById(`${prefix}HotTopicsMeta`);
  if (!bodyEl) return;
  try {
    const data = await apiFetch("/api/hot-topics");
    const skills = data.hot_skills || [];
    if (metaEl) metaEl.textContent = data.total_jobs ? `(${data.total_jobs} jobs analyzed)` : "";
    if (!skills.length) {
      bodyEl.innerHTML = `<p style="color:var(--muted);margin:0;">No company skill requirements collected yet.</p>`;
      return;
    }
    const maxCount = skills[0].count || 1;
    const topPicks = skills.slice(0, 5).map((s) => s.name).join(", ");
    bodyEl.innerHTML = `
      <div style="font-size:0.82rem;color:var(--muted);margin-bottom:10px;">
        <strong>Recommended extra-session focus:</strong> ${esc(topPicks)}
      </div>
      <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:10px;">
        ${skills
          .slice(0, 12)
          .map((s) => {
            const w = Math.max(10, Math.round((s.count / maxCount) * 100));
            const samples = Array.isArray(s.sample_subtopics) ? s.sample_subtopics : [];
            const peekTxt = samples.length ? samples.join(" · ") : "View job roles & related skills →";
            const actBtn = isFaculty
              ? `<button type="button" class="btn btn-outline btn-sm" style="padding:2px 8px;font-size:0.7rem;margin-top:6px;" onclick="event.stopPropagation(); scheduleHotTopic('${escJs(s.name)}')">+ Schedule Topic</button>`
              : "";
            return `
              <div onclick="openHotTopicDetail('${escJs(s.name)}')" style="cursor:pointer;padding:10px 12px;border:1px solid var(--border);border-radius:11px;background:#f8fafc;transition:border-color 0.15s;" onmouseover="this.style.borderColor='var(--accent,#0a558c)'" onmouseout="this.style.borderColor='var(--border)'">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                  <strong style="font-size:0.86rem;">${esc(s.name)} ↗</strong>
                  <span class="badge badge-info">${s.count} jobs · ${s.pct}%</span>
                </div>
                <div style="height:5px;background:#e2e8f0;border-radius:99px;margin:6px 0 4px;overflow:hidden;">
                  <div style="height:100%;width:${w}%;background:var(--accent,#0a558c);border-radius:99px;"></div>
                </div>
                <div style="font-size:0.72rem;color:var(--muted);line-height:1.35;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;" title="${esc(peekTxt)}">${esc(peekTxt)}</div>
                ${actBtn}
              </div>`;
          })
          .join("")}
      </div>`;
  } catch (err) {
    bodyEl.innerHTML = `<p style="color:var(--muted);margin:0;">${esc(err.message)}</p>`;
  }
}

function scheduleHotTopic(skillName, subtopic = "") {
  switchPortalTab("faculty", "topics");
  if (typeof openFacAddTopicModal === "function") openFacAddTopicModal();
  const sub = document.getElementById("facTopicSubject");
  const top = document.getElementById("facTopicName");
  if (sub) sub.value = skillName;
  if (top) {
    top.value = subtopic ? `${skillName}: ${subtopic}` : `${skillName} — Interview Prep & Extra Session`;
    top.focus();
  }
}

let _lastPingDate = "";
function pingDailyActivity() {
  const role = getRole();
  if (!getToken() || (role !== "student" && role !== "faculty")) return;
  const today = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
  if (_lastPingDate === today) return;
  _lastPingDate = today;
  apiFetch("/api/activity/ping", { method: "POST" }).catch(() => { _lastPingDate = ""; });
}

function renderFeedbackSummaryHtml(summary, title, shareActionHtml = "") {
  if (!summary || !summary.count) {
    return `<p style="color:var(--muted);margin:0;">No anonymous feedback responses submitted yet.</p>`;
  }
  const a = summary.averages;
  const bars = [
    ["A) Concepts Taught Well", a.concepts],
    ["B) Teacher Explanation", a.explanation],
    ["C) Practicals Covered", a.practicals],
    ["D) Doubts Addressed", a.doubts],
    ["F) Interview Qs Discussed", a.interview_qns],
    ["G) Classes On Time", a.on_time],
  ];
  const barHtml = bars
    .map(([lbl, val]) => {
      const pct = Math.min(100, Math.round((val / 5) * 100));
      const color = val >= 4 ? "#15803d" : val >= 3 ? "#0284c7" : "#d97706";
      return `<div style="margin-bottom:8px;">
        <div style="display:flex;justify-content:space-between;font-size:0.82rem;font-weight:600;margin-bottom:3px;"><span>${esc(lbl)}</span><span>${val} / 5</span></div>
        <div style="height:7px;background:#e2e8f0;border-radius:99px;overflow:hidden;"><div style="height:100%;width:${pct}%;background:${color};border-radius:99px;"></div></div>
      </div>`;
    })
    .join("");
  const sugHtml = (summary.suggestions || []).length
    ? `<ul style="margin:6px 0 0;padding-left:18px;font-size:0.84rem;">${summary.suggestions.map((s) => `<li style="margin-bottom:4px;">${esc(s.text)} <span style="font-size:0.74rem;color:var(--muted);">(${esc(s.week_key)})</span></li>`).join("")}</ul>`
    : `<p style="font-size:0.82rem;color:var(--muted);margin:4px 0 0;">No written suggestions submitted.</p>`;

  return `
    <div style="border:1px solid var(--border);border-radius:12px;padding:16px;margin-bottom:14px;background:#fff;">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px;">
        <div><strong>${esc(title)}</strong> <span class="badge badge-info">${summary.count} anonymous response(s)</span> <span class="badge badge-success">Avg: ${a.overall} / 5</span></div>
        ${shareActionHtml}
      </div>
      ${barHtml}
      <div style="margin:12px 0;">
        <div style="display:flex;justify-content:space-between;font-size:0.82rem;font-weight:600;margin-bottom:4px;"><span>E) Theory vs Practical Split</span><span>${a.theory_pct}% Theory / ${a.practical_pct}% Practical</span></div>
        <div style="display:flex;height:10px;border-radius:99px;overflow:hidden;background:#e2e8f0;">
          <div style="width:${a.theory_pct}%;background:#0a558c;"></div>
          <div style="width:${a.practical_pct}%;background:#4ba82e;"></div>
        </div>
      </div>
      <div style="margin-top:12px;padding:10px 12px;border-radius:10px;background:#f8fafc;border:1px solid var(--border);">
        <strong style="font-size:0.83rem;">H) Suggestions &amp; Scope for Improvisation</strong>
        ${sugHtml}
      </div>
    </div>`;
}


