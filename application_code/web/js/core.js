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
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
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
                <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:6px;">
                  <strong style="font-size:0.86rem;line-height:1.25;">${esc(s.name)} ↗</strong>
                </div>
                <div style="font-size:0.73rem;font-weight:700;color:#0a558c;margin-top:3px;line-height:1.3;">${s.count} jobs and ${s.pct}% require this skill</div>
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

// =========================================================
// SHARED: JOB AGE, DONUT PIE CHART & COMPLETED TOPICS
// =========================================================
function getIstDateStr(nowMs = Date.now()) {
  return new Date(nowMs + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
}

function parseToIstDateStr(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  if (/^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}/.test(s) && /IST/i.test(s)) return s.slice(0, 10);
  const parsed = Date.parse(s);
  if (Number.isFinite(parsed)) {
    return new Date(parsed + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
  }
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(s);
  return m ? m[1] : "";
}

function formatJobAge(j) {
  const raw = j?.date_posted || j?.uploaded_at || "";
  const jobDate = parseToIstDateStr(raw);
  if (!jobDate) return { label: "Recent", cls: "age-old", title: "Posted date unavailable" };
  const todayStr = getIstDateStr();
  const [ty, tm, td] = todayStr.split("-").map(Number);
  const [jy, jm, jd] = jobDate.split("-").map(Number);
  const diff = Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(jy, jm - 1, jd)) / 86400000);
  if (diff <= 0) return { label: "Today", cls: "age-today", title: `Posted ${jobDate}` };
  if (diff === 1) return { label: "1 day ago", cls: "age-1d", title: `Posted ${jobDate}` };
  if (diff === 2) return { label: "2 days ago", cls: "age-2d", title: `Posted ${jobDate}` };
  return { label: `${diff} days ago`, cls: "age-old", title: `Posted ${jobDate}` };
}

function buildDonutPieHtml(segments, centerTop, centerSub, size = 156, strokeW = 24) {
  const r = (size - strokeW) / 2 - 4;
  const cx = size / 2;
  const cy = size / 2;
  const circ = 2 * Math.PI * r;
  const valid = (segments || []).filter((s) => Number(s.value || 0) > 0);
  const total = valid.reduce((sum, s) => sum + Number(s.value || 0), 0);

  let offset = 0;
  const arcs = total > 0
    ? valid
        .map((s) => {
          const val = Number(s.value || 0);
          const len = valid.length === 1 ? circ : (val / total) * circ;
          const dash = `${len.toFixed(2)} ${circ.toFixed(2)}`;
          const el = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${esc(s.color)}" stroke-width="${strokeW}" stroke-dasharray="${dash}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 ${cx} ${cy})"><title>${esc(s.label)}: ${val} (${Math.round((val / total) * 100)}%)</title></circle>`;
          offset += len;
          return el;
        })
        .join("")
    : "";

  const fontSize = size <= 104 ? "1.05rem" : size <= 130 ? "1.22rem" : "1.5rem";
  const subSize = size <= 104 ? "0.62rem" : "0.7rem";
  return `
    <div class="topic-pie-wrap" style="width:${size}px;height:${size}px;margin:0 auto;">
      <svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" role="img" aria-label="${esc(centerSub || "Chart")}">
        <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="#e2e8f0" stroke-width="${strokeW}" />
        ${arcs}
      </svg>
      <div class="topic-pie-center">
        <strong style="font-size:${fontSize};">${esc(String(centerTop ?? total))}</strong>
        <span style="font-size:${subSize};">${esc(String(centerSub || ""))}</span>
      </div>
    </div>`;
}

function formatDayGroupLabel(dateStr, daysAgo) {
  if (!dateStr) return "Earlier";
  if (daysAgo === 0) return `Today · ${dateStr}`;
  if (daysAgo === 1) return `Yesterday · ${dateStr}`;
  if (daysAgo !== null && daysAgo > 1) return `${daysAgo} days ago · ${dateStr}`;
  return dateStr;
}

function renderCompletedTopicsWidget(bodyEl, payload, activeRange, setRangeFnName, isFaculty = false) {
  if (!bodyEl) return;
  const counts = payload?.counts || { today: 0, d7: 0, d15: 0, d30: 0, all: 0 };
  const allItems = Array.isArray(payload?.items) ? payload.items : [];
  const filtered = allItems.filter((x) => {
    if (activeRange === "today") return x.days_ago === 0;
    if (activeRange === "7") return x.days_ago !== null && x.days_ago >= 0 && x.days_ago <= 7;
    if (activeRange === "15") return x.days_ago !== null && x.days_ago >= 0 && x.days_ago <= 15;
    if (activeRange === "30") return x.days_ago !== null && x.days_ago >= 0 && x.days_ago <= 30;
    return true;
  });

  const tabs = [
    { key: "today", label: "Today", count: counts.today },
    { key: "7", label: "Last Week (7d)", count: counts.d7 },
    { key: "15", label: "Last 15 Days", count: counts.d15 },
    { key: "30", label: "Last 30 Days", count: counts.d30 },
    { key: "all", label: "All", count: counts.all },
  ];
  const tabsHtml = `
    <div class="ct-range-bar">
      ${tabs
        .map(
          (t) => `<button type="button" class="ct-range-pill ${activeRange === t.key ? "active" : ""}" onclick="${setRangeFnName}('${t.key}')">${esc(t.label)} <span class="ct-cnt">${t.count}</span></button>`
        )
        .join("")}
    </div>`;

  if (!filtered.length) {
    let hintHtml = "";
    if (activeRange === "today" && counts.d7 > 0) {
      hintHtml = `<button type="button" class="btn btn-outline btn-sm" style="margin-top:8px;" onclick="${setRangeFnName}('7')">View Last Week (${counts.d7} topics) →</button>`;
    } else if (activeRange === "today" && counts.all > 0) {
      hintHtml = `<button type="button" class="btn btn-outline btn-sm" style="margin-top:8px;" onclick="${setRangeFnName}('all')">View All Completed (${counts.all} topics) →</button>`;
    } else if (activeRange !== "all" && counts.all > 0) {
      hintHtml = `<button type="button" class="btn btn-outline btn-sm" style="margin-top:8px;" onclick="${setRangeFnName}('all')">View All Completed (${counts.all}) →</button>`;
    }
    const emptyMsg = activeRange === "today"
      ? (isFaculty ? "No topics marked completed today yet. Mark a topic covered in Topics & Auto-Test to see it here." : "No topics marked completed by your trainer today yet.")
      : "No completed topics found for this time period.";
    bodyEl.innerHTML = `${tabsHtml}<div class="ct-empty"><p style="margin:0;color:var(--muted);font-size:0.86rem;">${esc(emptyMsg)}</p>${hintHtml}</div>`;
    return;
  }

  // Group by date_str
  const groupsMap = new Map();
  for (const item of filtered) {
    const key = item.date_str || "Unknown";
    if (!groupsMap.has(key)) groupsMap.set(key, { date_str: item.date_str, days_ago: item.days_ago, items: [] });
    groupsMap.get(key).items.push(item);
  }
  const groups = [...groupsMap.values()];

  const groupsHtml = groups
    .map((g, idx) => {
      const label = formatDayGroupLabel(g.date_str, g.days_ago);
      const isOpen = idx === 0 ? "open" : "";
      const itemsHtml = g.items
        .map((it) => {
          const timeTxt = /^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}/.test(it.covered_at || "") ? `${it.covered_at.slice(11, 16)} IST` : "";
          const srcTag = it.source === "custom" ? `<span class="badge badge-purple" style="font-size:0.66rem;">Custom</span>` : "";
          const metaParts = [
            it.course ? esc(it.course) : "",
            isFaculty && it.batch ? `Batch: ${esc(it.batch)}` : "",
            it.faculty_name ? `Trainer: ${esc(it.faculty_name)}` : "",
            timeTxt ? esc(timeTxt) : "",
          ].filter(Boolean).join(" · ");
          let actionHtml = "";
          const note = it.class_note || null;
          if (!isFaculty) {
            const parts = [];
            if (note) {
              if (note.file_url) {
                parts.push(`<a class="btn btn-notes-link btn-sm" style="padding:3px 10px;font-size:0.72rem;white-space:nowrap;" target="_blank" rel="noopener" href="${esc(note.file_url)}" title="Open Today's Class Notes PDF in Google Drive">📄 Class Notes</a>`);
              } else {
                parts.push(`<button type="button" class="btn btn-notes-link btn-sm" style="padding:3px 10px;font-size:0.72rem;white-space:nowrap;" onclick="openClassNotesPreview('${escJs(note.id)}')">📄 Class Notes</button>`);
              }
            }
            if (it.assessment_id) {
              parts.push(
                it.result
                  ? `<span class="badge badge-success" style="font-size:0.7rem;white-space:nowrap;">✓ Completed (${Math.round(Number(it.result.percentage || 0))}%)</span>`
                  : `<button type="button" class="btn btn-primary btn-sm" style="padding:3px 10px;font-size:0.72rem;white-space:nowrap;" onclick="openTopicAssessment('${escJs(it.assessment_id)}')">Take Test →</button>`
              );
            }
            actionHtml = parts.length ? `<div class="ct-item-actions">${parts.join("")}</div>` : "";
          } else {
            const parts = [];
            const payload = JSON.stringify({
              note_id: note?.id || "",
              topic_ref_id: it.source === "notes_only" ? "" : (it.id || ""),
              source_type: it.source || "curriculum",
              batch_name: it.batch || "",
              course_name: it.course || "",
              topic_title: it.title || "",
              att_date: it.date_str || getIstDateStr(),
            });
            if (note) {
              if (note.file_url) {
                parts.push(`<a class="btn btn-notes-link btn-sm" style="padding:3px 9px;font-size:0.72rem;white-space:nowrap;" target="_blank" rel="noopener" href="${esc(note.file_url)}">📄 Notes PDF</a>`);
              } else {
                parts.push(`<button type="button" class="btn btn-notes-link btn-sm" style="padding:3px 9px;font-size:0.72rem;white-space:nowrap;" onclick="openClassNotesPreview('${escJs(note.id)}')">📄 Preview</button>`);
              }
              parts.push(`<button type="button" class="btn btn-outline btn-sm" style="padding:3px 8px;font-size:0.7rem;white-space:nowrap;" title="Re-upload or update class speech notes" onclick='openClassNotesModal(${esc(payload)})'>↻ Update</button>`);
            } else {
              parts.push(`<button type="button" class="btn btn-outline btn-sm" style="padding:3px 9px;font-size:0.72rem;white-space:nowrap;" onclick='openClassNotesModal(${esc(payload)})'>🎙️ Upload Speech</button>`);
            }
            actionHtml = `<div class="ct-item-actions">${parts.join("")}</div>`;
          }
          return `
            <div class="ct-item">
              <div class="ct-item-dot">✓</div>
              <div style="min-width:0;flex:1;">
                <div class="ct-item-title">${it.main_topic ? `<span class="ct-main-topic">${esc(it.main_topic)}</span> → ` : ""}${esc(it.title)} ${srcTag}</div>
                <div class="ct-item-meta">${metaParts}</div>
              </div>
              ${actionHtml}
            </div>`;
        })
        .join("");
      return `
        <details class="ct-day-group" ${isOpen}>
          <summary class="ct-day-summary">
            <span class="ct-day-title">${esc(label)}</span>
            <span class="badge ${g.days_ago === 0 ? "badge-success" : "badge-info"}">${g.items.length} topic${g.items.length === 1 ? "" : "s"}</span>
          </summary>
          <div class="ct-day-list">${itemsHtml}</div>
        </details>`;
    })
    .join("");

  bodyEl.innerHTML = `${tabsHtml}<div class="ct-groups-wrap">${groupsHtml}</div>`;
}

// =========================================================
// CLASS NOTES: SAFE MARKDOWN RENDERER & IN-APP PREVIEW MODAL
// =========================================================
function renderInlineMdSafe(str) {
  let s = esc(str);
  s = s.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/`([^`]+)`/g, "<code>$1</code>");
  return s;
}

function renderSimpleMarkdownHtml(md) {
  const lines = String(md || "").replace(/\r\n/g, "\n").split("\n");
  const out = [];
  let inCode = false;
  let codeBuf = [];
  let listTag = null;
  const closeList = () => { if (listTag) { out.push(`</${listTag}>`); listTag = null; } };

  for (const raw of lines) {
    const trimmed = raw.trim();
    if (/^```/.test(trimmed)) {
      closeList();
      if (!inCode) { inCode = true; codeBuf = []; }
      else {
        inCode = false;
        out.push(`<pre><code>${esc(codeBuf.join("\n"))}</code></pre>`);
        codeBuf = [];
      }
      continue;
    }
    if (inCode) { codeBuf.push(raw); continue; }
    if (!trimmed) { closeList(); continue; }
    if (/^#\s+/.test(trimmed)) { closeList(); out.push(`<h1>${renderInlineMdSafe(trimmed.replace(/^#\s+/, ""))}</h1>`); continue; }
    if (/^##\s+/.test(trimmed)) { closeList(); out.push(`<h2>${renderInlineMdSafe(trimmed.replace(/^##\s+/, ""))}</h2>`); continue; }
    if (/^###\s+/.test(trimmed)) { closeList(); out.push(`<h3>${renderInlineMdSafe(trimmed.replace(/^###\s+/, ""))}</h3>`); continue; }
    if (/^>\s*/.test(trimmed)) { closeList(); out.push(`<blockquote>${renderInlineMdSafe(trimmed.replace(/^>\s*/, ""))}</blockquote>`); continue; }
    const leadSpaces = raw.match(/^(\s*)/)?.[1]?.length || 0;
    if (/^[-*]\s+/.test(trimmed)) {
      if (listTag !== "ul") { closeList(); out.push("<ul>"); listTag = "ul"; }
      const cls = leadSpaces >= 2 ? ` class="sub-pt"` : "";
      out.push(`<li${cls}>${renderInlineMdSafe(trimmed.replace(/^[-*]\s+/, ""))}</li>`);
      continue;
    }
    const nm = /^(\d+)[.)]\s+(.*)$/.exec(trimmed);
    if (nm) {
      if (listTag !== "ol") { closeList(); out.push("<ol>"); listTag = "ol"; }
      out.push(`<li>${renderInlineMdSafe(nm[2])}</li>`);
      continue;
    }
    closeList();
    out.push(`<p style="margin:6px 0;">${renderInlineMdSafe(trimmed)}</p>`);
  }
  closeList();
  if (inCode && codeBuf.length) out.push(`<pre><code>${esc(codeBuf.join("\n"))}</code></pre>`);
  return out.join("\n");
}

let _lastPreviewNote = null;

async function openClassNotesPreview(noteId) {
  const modal = document.getElementById("notesPreviewModal");
  const titleEl = document.getElementById("npTitle");
  const metaEl = document.getElementById("npMeta");
  const bodyEl = document.getElementById("npBody");
  const driveBtn = document.getElementById("npDriveBtn");
  if (!modal) return;
  modal.classList.remove("hidden");
  titleEl.textContent = "📄 Loading Class Notes...";
  metaEl.textContent = "";
  bodyEl.innerHTML = `<p style="color:var(--muted);">Fetching structured notes...</p>`;
  driveBtn.classList.add("hidden");
  try {
    const data = await apiFetch(`/api/class-notes/detail?id=${encodeURIComponent(noteId)}`);
    const n = data.note || {};
    _lastPreviewNote = n;
    titleEl.textContent = `📄 ${n.topic_title || "Today's Class Notes"}`;
    metaEl.textContent = [
      n.batch_name ? `Batch: ${n.batch_name}` : "",
      n.faculty_name ? `Trainer: ${n.faculty_name}` : "",
      n.att_date ? `Date: ${n.att_date}` : "",
      n.transcript_words ? `${n.transcript_words} spoken words` : "",
    ].filter(Boolean).join(" · ");
    bodyEl.innerHTML = renderSimpleMarkdownHtml(n.notes_markdown || "No notes content found.");
    if (n.file_url && /^https?:\/\//i.test(String(n.file_url))) {
      driveBtn.href = n.file_url;
      driveBtn.classList.remove("hidden");
    }
  } catch (err) {
    bodyEl.innerHTML = `<div class="alert alert-err show">${esc(err.message)}</div>`;
  }
}

function closeNotesPreviewModal() {
  document.getElementById("notesPreviewModal")?.classList.add("hidden");
}

function printClassNotesPreview() {
  const n = _lastPreviewNote;
  if (!n) return;
  const w = window.open("", "_blank", "width=850,height=700");
  if (!w) { alert("Please allow pop-ups to print or save as PDF."); return; }
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"/><title>${esc(n.topic_title || "Class Notes")}</title>
    <style>body{font-family:Segoe UI,Arial,sans-serif;max-width:780px;margin:24px auto;padding:0 20px;color:#1e293b;line-height:1.55;}
    h1{color:#0a558c;margin-bottom:4px;} h2{color:#0a558c;border-bottom:2px solid #0d9488;padding-bottom:3px;margin-top:20px;}
    blockquote{background:#f0f9ff;border-left:4px solid #0a558c;padding:10px 14px;margin:10px 0;}
    pre{background:#f1f5f9;padding:10px 12px;border-radius:6px;overflow:auto;} li.sub-pt{margin-left:18px;list-style:circle;}
    .meta{color:#64748b;font-size:12px;margin-bottom:16px;}</style></head><body>
    <div class="meta"><strong>Quantum Learnings · Today's Class Notes</strong> — ${esc(n.batch_name || "")} · ${esc(n.faculty_name || "")} · ${esc(n.att_date || "")}</div>
    ${renderSimpleMarkdownHtml(n.notes_markdown || "")}
    </body></html>`);
  w.document.close();
  w.focus();
  setTimeout(() => w.print(), 250);
}


