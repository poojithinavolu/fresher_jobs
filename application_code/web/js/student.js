// =========================================================
// 1. STUDENT PORTAL
// =========================================================
async function initStudentPortal() {
  const user = getUser() || {};
  const firstName = String(user.name || "Student").trim().split(/\s+/)[0];
  document.getElementById("stuSidebarUser").textContent = `${user.name || "Student"}${user.batch ? ` (${user.batch})` : ""}`;
  const greetEl = document.getElementById("stuMobGreeting");
  const subEl = document.getElementById("stuMobSubtitle");
  if (greetEl) greetEl.textContent = `Hi, ${firstName} 👋`;
  if (subEl) subEl.textContent = `${user.batch || user.project || "Quantum Learnings"} · Student`;
  renderStudentProfile(user);
  await refreshStudentAll();
}

let _stuCompletedTopicsCache = null;
let _stuCompletedTopicsRange = "today";

async function refreshStudentAll() {
  await Promise.all([
    loadGeofenceStatus("student", true),
    loadStudentCompletedTopics(),
    loadHotTopics("stu", false),
    loadStudentJobs(),
    loadStudentAssessments(),
    loadStudentApplications(),
    loadStudentCustomAssessments(),
  ]);
}

function setStudentCompletedRange(range) {
  _stuCompletedTopicsRange = range || "today";
  renderCompletedTopicsWidget(
    document.getElementById("stuCompletedTopicsBody"),
    _stuCompletedTopicsCache,
    _stuCompletedTopicsRange,
    "setStudentCompletedRange",
    false
  );
}

async function loadStudentCompletedTopics() {
  const bodyEl = document.getElementById("stuCompletedTopicsBody");
  const badgeEl = document.getElementById("stuCompTopicsBadge");
  const metaEl = document.getElementById("stuCompTopicsMeta");
  if (!bodyEl) return;
  try {
    const data = await apiFetch("/api/student/completed-topics");
    _stuCompletedTopicsCache = data;
    const c = data.counts || {};
    if (badgeEl) {
      badgeEl.textContent = `Today: ${c.today || 0}`;
      badgeEl.className = `badge ${(c.today || 0) > 0 ? "badge-success" : "badge-info"}`;
    }
    if (metaEl) {
      metaEl.textContent = data.batch
        ? `Batch: ${data.batch} · ${c.all || 0} completed topic${c.all === 1 ? "" : "s"} logged`
        : "Topics completed by your faculty — open any day to review";
    }
    renderCompletedTopicsWidget(bodyEl, data, _stuCompletedTopicsRange, "setStudentCompletedRange", false);
  } catch (err) {
    bodyEl.innerHTML = `<p style="color:var(--muted);margin:0;font-size:0.84rem;">${esc(err.message)}</p>`;
  }
}

function renderStudentProfile(u) {
  const projSel = document.getElementById("profProject");
  const yrSel = document.getElementById("profGradYear");
  const expSel = document.getElementById("profExpType");
  if (projSel) {
    const opts = [...new Set([...(portalConfig.projects || []), u.project].filter(Boolean))];
    projSel.innerHTML = opts.map((p) => `<option value="${esc(p)}">${esc(p)}</option>`).join("");
  }
  if (yrSel) {
    const opts = [...new Set([...(portalConfig.graduation_years || []), u.graduation_year].filter(Boolean))];
    yrSel.innerHTML = opts.map((y) => `<option value="${esc(y)}">${esc(y)}</option>`).join("");
  }
  if (expSel) {
    const opts = [...new Set([...(portalConfig.experience_types || []), u.experience_type].filter(Boolean))];
    expSel.innerHTML = opts.map((x) => `<option value="${esc(x)}">${esc(x)}</option>`).join("");
  }

  document.getElementById("profBatchBadge").textContent = `Batch: ${u.batch || "Not Assigned"}`;
  document.getElementById("profName").value = u.name || "";
  document.getElementById("profEmail").value = u.email || "";
  document.getElementById("profPhone").value = u.phone || "";
  if (projSel) projSel.value = u.project || "";
  document.getElementById("profCollege").value = u.college || "";
  document.getElementById("profSkills").value = u.skills || "";
  document.getElementById("profStream").value = u.stream || "";
  if (yrSel) yrSel.value = u.graduation_year || "";
  if (expSel) expSel.value = u.experience_type || "Fresher";
  document.getElementById("profLocation").value = u.location || "";
  document.getElementById("profTrainer").value = u.trainer || "";
  document.getElementById("profNewPassword").value = "";
}

function addQuickSkill(inputId, skill) {
  const el = document.getElementById(inputId);
  if (!el) return;
  const cur = el.value.split(",").map((s) => s.trim()).filter(Boolean);
  if (!cur.some((x) => x.toLowerCase() === skill.toLowerCase())) cur.push(skill);
  el.value = cur.join(", ");
  el.focus();
}

document.getElementById("stuProfileForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  clearAlert("stuProfileFeedback");
  const btn = document.getElementById("profSaveBtn");
  btn.disabled = true;
  btn.textContent = "Saving...";
  try {
    const data = await apiFetch("/api/student/profile", {
      method: "POST",
      body: JSON.stringify({
        name: document.getElementById("profName").value.trim(),
        phone: document.getElementById("profPhone").value.trim(),
        project: document.getElementById("profProject").value,
        college: document.getElementById("profCollege").value.trim(),
        skills: document.getElementById("profSkills").value.trim(),
        stream: document.getElementById("profStream").value.trim(),
        graduation_year: document.getElementById("profGradYear").value,
        experience_type: document.getElementById("profExpType").value,
        location: document.getElementById("profLocation").value.trim(),
        trainer: document.getElementById("profTrainer").value.trim(),
        new_password: document.getElementById("profNewPassword").value,
      }),
    });
    if (data.student) {
      saveAuthSession(getToken(), getRole(), data.student);
      document.getElementById("stuSidebarUser").textContent = `${data.student.name || "Student"}${data.student.batch ? ` (${data.student.batch})` : ""}`;
      const greetEl = document.getElementById("stuMobGreeting");
      if (greetEl) greetEl.textContent = `Hi, ${String(data.student.name || "Student").trim().split(/\s+/)[0]} 👋`;
      renderStudentProfile(data.student);
      // Immediately recalculate Job Match % & skill chips from the updated skills/city/stream!
      await loadStudentJobs();
    }
    showAlert("stuProfileFeedback", (data.message || "Profile updated successfully!") + " Your Job Match % has been refreshed.");
  } catch (err) {
    showAlert("stuProfileFeedback", err.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = "💾 Save Profile Changes";
  }
});

function canonicalCityHub(rawLoc) {
  const s = String(rawLoc || "").trim();
  if (!s) return "";
  const low = s.toLowerCase();
  if (/bengaluru|bangalore|\bblore\b|\bka,\s*india\b/.test(low)) return "Bengaluru / Bangalore";
  if (/hyderabad|secunderabad|\bts,\s*india\b/.test(low)) return "Hyderabad";
  if (/\bpune\b|hinjewadi|pimpri|chinchwad/.test(low)) return "Pune";
  if (/mumbai|navi mumbai|thane/.test(low)) return "Mumbai";
  if (/chennai|\btn,\s*india\b/.test(low)) return "Chennai";
  if (/delhi|noida|gurgaon|gurugram|ncr|faridabad|ghaziabad/.test(low)) return "Delhi NCR";
  if (/kolkata/.test(low)) return "Kolkata";
  if (/remote|work from home|\bwfh\b|anywhere|pan india/.test(low)) return "Remote / Pan India";
  return s.split(",")[0].trim() || s;
}

function resetStudentJobFilters() {
  const s = document.getElementById("stuSearchInput"); if (s) s.value = "";
  const c = document.getElementById("stuCityFilter"); if (c) c.value = "";
  const r = document.getElementById("stuRoleFilter"); if (r) r.value = "";
  const m = document.getElementById("stuMatchFilter"); if (m) m.value = "0";
  const o = document.getElementById("stuSortFilter"); if (o) o.value = "newest";
  renderStudentCards();
}

async function loadStudentJobs() {
  try {
    const data = await apiFetch("/api/jobs?scope=student");
    studentJobsCache = data.jobs || [];
    document.getElementById("studentCountBadge").textContent = studentJobsCache.length;
    document.getElementById("stuKpiJobs").textContent = studentJobsCache.length;
    document.getElementById("studentUpdatedAt").textContent = data.updated_at ? `Updated: ${new Date(data.updated_at).toLocaleString()}` : "";

    const cities = [...new Set(studentJobsCache.map((j) => canonicalCityHub(j.location)).filter(Boolean))].sort();
    const roles = [...new Set(studentJobsCache.map((j) => j.tech_category).filter(Boolean))].sort();
    document.getElementById("stuCityFilter").innerHTML = `<option value="">All Cities</option>${cities.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join("")}`;
    document.getElementById("stuRoleFilter").innerHTML = `<option value="">All Roles</option>${roles.map((r) => `<option value="${esc(r)}">${esc(r)}</option>`).join("")}`;

    const hintEl = document.getElementById("stuMatchHint");
    if (hintEl) {
      if (data.has_profile_match) {
        const strong = studentJobsCache.filter((j) => Number(j.match_score || 0) >= 70).length;
        hintEl.innerHTML = `✨ Smart Match active from your profile skills &amp; city — <strong>${strong}</strong> strong match${strong === 1 ? "" : "es"} (≥70%).`;
      } else {
        hintEl.innerHTML = `💡 Add your <strong>skills</strong> and <strong>preferred city</strong> in <em>My Profile</em> to unlock personalized Skill Match %.`;
      }
    }

    renderStudentCards();
    document.getElementById("stuDashJobsPreview").innerHTML = studentJobsCache.length
      ? studentJobsCache
          .slice(0, 4)
          .map((j) => {
            const initial = (j.company || j.title || "Q").trim().charAt(0).toUpperCase();
            const age = formatJobAge(j);
            return `
              <div class="job-mini-card">
                <div class="job-mini-left">
                  <div class="job-mini-logo">${esc(initial)}</div>
                  <div style="min-width:0;">
                    <div class="job-mini-title">${esc(j.title)}</div>
                    <div class="job-mini-meta">${esc(j.company || "Company")} · ${esc(j.location || "India")} · <span class="age-pill ${age.cls}" title="${esc(age.title)}">${esc(age.label)}</span></div>
                  </div>
                </div>
                <a class="job-mini-apply" target="_blank" rel="noopener" href="${esc(j.apply_url)}"
                   data-sheet-id="${esc(j.applicant_sheet_id || "")}"
                   data-title="${esc(j.title || "")}"
                   data-company="${esc(j.company || "")}"
                   data-url="${esc(j.apply_url || "")}"
                   onclick="trackJobApply(this)">Apply Now</a>
              </div>`;
          })
          .join("")
      : `<p style="color:var(--muted);margin:0;">No fresh jobs in the last 72h.</p>`;
  } catch (err) {
    document.getElementById("studentCardsGrid").innerHTML = `<div class="panel-card">${esc(err.message)}</div>`;
  }
}

function buildJobCardHtml(j) {
  const age = formatJobAge(j);
  const hasMatch = typeof j.match_score === "number" && Number.isFinite(j.match_score);
  const matchCls = hasMatch
    ? j.match_score >= 70 ? "match-high" : j.match_score >= 40 ? "match-med" : "match-low"
    : "";
  const matchBadge = hasMatch
    ? `<span class="match-pill ${matchCls}" title="Skill &amp; location match against your profile">${j.match_score}% match</span>`
    : "";
  const stageSlug = String(j.funnel_stage || "").toLowerCase().replace(/\s+/g, "-");
  const stageBadge = j.funnel_stage
    ? `<span class="funnel-stage-pill stage-${esc(stageSlug)}">${esc(j.funnel_stage)}</span>`
    : "";
  const matchedChips = (Array.isArray(j.matched_skills) ? j.matched_skills : []).slice(0, 3)
    .map((s) => `<span class="skill-chip matched">✓ ${esc(s)}</span>`).join("");
  const missingChips = (Array.isArray(j.missing_skills) ? j.missing_skills : []).slice(0, 2)
    .map((s) => `<span class="skill-chip missing">+ ${esc(s)}</span>`).join("");
  const skillStrip = matchedChips || missingChips
    ? `<div class="job-match-strip">${matchedChips}${missingChips}</div>`
    : "";

  return `
    <div class="job-card">
      <div>
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:6px;flex-wrap:wrap;">
          <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
            <span class="badge badge-info">${esc(j.tech_category || "Fresher")}</span>
            ${j.is_new ? '<span class="badge badge-success">NEW</span>' : ""}
            <span class="age-pill ${age.cls}" title="${esc(age.title)}">🕒 ${esc(age.label)}</span>
            ${stageBadge}
          </div>
          ${matchBadge}
        </div>
        <h3>${esc(j.title)}</h3>
        <div class="job-company">${esc(j.company)}</div>
        <div class="job-meta">📍 ${esc(j.location || "India")}${j.location_match ? " · 🎯 City Match" : ""} · 💼 ${esc(j.experience_range || "Fresher")}</div>
        ${skillStrip}
      </div>
      <div class="job-actions">
        <a class="btn-card btn-card-primary" target="_blank" rel="noopener" href="${esc(j.apply_url)}"
           data-sheet-id="${esc(j.applicant_sheet_id || "")}"
           data-title="${esc(j.title || "")}"
           data-company="${esc(j.company || "")}"
           data-url="${esc(j.apply_url || "")}"
           onclick="trackJobApply(this)">Apply Now ↗</a>
        ${j.prep_url ? `<a class="btn-card" target="_blank" rel="noopener" href="${esc(j.prep_url)}"
           data-title="${esc(j.title || "")}"
           data-company="${esc(j.company || "")}"
           data-url="${esc(j.apply_url || "")}"
           onclick="trackJobFunnelStage(this, 'Prep Opened')">Interview Prep 📄</a>` : `<span class="btn-card" style="opacity:0.5;cursor:default;">Prep N/A</span>`}
        <label class="btn-card" style="margin:0;">
          <span class="proof-btn-label">Upload Proof 📸</span>
          <input type="file" accept="image/*" class="hidden"
                 data-company="${esc(j.company || "")}"
                 data-title="${esc(j.title || "")}"
                 data-url="${esc(j.apply_url || "")}"
                 onchange="uploadJobProof(this)" />
        </label>
        <button type="button" class="btn-card"
                data-url="${esc(j.apply_url || "")}"
                data-title="${esc(j.title || "")}"
                data-company="${esc(j.company || "")}"
                data-skills="${esc(j.required_skills || j.tech_category || "")}"
                onclick="openJobAssessment(this)">Assessment 📝</button>
      </div>
    </div>`;
}

function renderStudentCards() {
  const q = (document.getElementById("stuSearchInput")?.value || "").toLowerCase();
  const city = document.getElementById("stuCityFilter")?.value || "";
  const role = document.getElementById("stuRoleFilter")?.value || "";
  const minMatch = Number(document.getElementById("stuMatchFilter")?.value || 0);
  const sortMode = document.getElementById("stuSortFilter")?.value || "newest";
  const filtered = studentJobsCache.filter((j) => {
    if (city && canonicalCityHub(j.location) !== city) return false;
    if (role && j.tech_category !== role) return false;
    if (minMatch > 0 && Number(j.match_score ?? -1) < minMatch) return false;
    if (q && !`${j.title} ${j.company} ${j.required_skills} ${j.location}`.toLowerCase().includes(q)) return false;
    return true;
  });
  if (sortMode === "match") {
    filtered.sort((a, b) => Number(b.match_score ?? -1) - Number(a.match_score ?? -1));
  }
  document.getElementById("studentCardsGrid").innerHTML = filtered.length
    ? filtered.map(buildJobCardHtml).join("")
    : `<div class="panel-card" style="grid-column:1/-1;text-align:center;color:var(--muted);">No matching jobs found. Try clearing filters or lowering the Match % threshold.</div>`;
}

async function trackJobFunnelStage(el, stage) {
  try {
    await apiFetch("/api/student/funnel", {
      method: "POST",
      body: JSON.stringify({
        stage,
        title: el.dataset.title || "",
        company: el.dataset.company || "",
        apply_url: el.dataset.url || "",
      }),
    });
    const urlLow = String(el.dataset.url || "").trim().toLowerCase();
    const hit = studentJobsCache.find((x) => String(x.apply_url || "").trim().toLowerCase() === urlLow);
    if (hit && !hit.funnel_stage) {
      hit.funnel_stage = stage;
      renderStudentCards();
    }
  } catch { /* non-blocking */ }
}

async function trackJobApply(el) {
  const applyUrl = el.dataset.url || "";
  const urlLow = applyUrl.trim().toLowerCase();
  const hit = studentJobsCache.find((x) => String(x.apply_url || "").trim().toLowerCase() === urlLow);
  if (hit && hit.funnel_stage !== "Rejected" && !["Shortlisted", "Interview", "Offered"].includes(hit.funnel_stage)) {
    hit.funnel_stage = "Applied";
    renderStudentCards();
  }
  try {
    await apiFetch("/api/track-apply", {
      method: "POST",
      keepalive: true,
      body: JSON.stringify({
        sheet_id: el.dataset.sheetId || "",
        title: el.dataset.title || "",
        company: el.dataset.company || "",
        apply_url: applyUrl,
      }),
    });
    loadStudentApplications();
  } catch { /* non-blocking when opening external apply link */ }
}

async function uploadJobProof(input) {
  const file = input.files?.[0];
  if (!file) return;
  if (file.size > 5 * 1024 * 1024) {
    alert("Screenshot is too large (max 5 MB).");
    input.value = "";
    return;
  }
  const applyUrl = input.dataset.url || "";
  const labelSpan = input.closest("label")?.querySelector(".proof-btn-label");
  if (labelSpan) labelSpan.textContent = "Uploading...";
  const reader = new FileReader();
  reader.onload = async () => {
    const base64 = String(reader.result || "").split(",")[1];
    try {
      await apiFetch("/api/upload-proof", {
        method: "POST",
        body: JSON.stringify({
          company: input.dataset.company || "Company",
          title: input.dataset.title || "Job",
          apply_url: applyUrl,
          mimeType: file.type || "image/png",
          base64,
        }),
      });
      if (labelSpan) labelSpan.textContent = "Proof Uploaded ✓";
      const urlLow = applyUrl.trim().toLowerCase();
      const hit = urlLow ? studentJobsCache.find((x) => String(x.apply_url || "").trim().toLowerCase() === urlLow) : null;
      if (hit && hit.funnel_stage !== "Rejected" && !["Shortlisted", "Interview", "Offered"].includes(hit.funnel_stage)) {
        hit.funnel_stage = "Applied";
        renderStudentCards();
      }
      alert("Application proof uploaded to Google Drive!");
      loadStudentApplications();
    } catch (err) {
      if (labelSpan) labelSpan.textContent = "Upload Proof 📸";
      alert("Upload failed: " + err.message);
    } finally {
      input.value = "";
    }
  };
  reader.readAsDataURL(file);
}

async function loadStudentAssessments() {
  try {
    const data = await apiFetch("/api/student/assessments");
    studentAssessmentsCache = data.assessments || [];
    const pending = studentAssessmentsCache.filter((a) => !a.result);
    document.getElementById("stuKpiPendingTests").textContent = pending.length;

    const renderList = (list, emptyMsg = "No topic assessments assigned yet.") =>
      list.length
        ? list
            .map(
              (a, i) => `
          <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;padding:12px 14px;border:1px solid var(--border);border-radius:12px;margin-bottom:10px;flex-wrap:wrap;">
            <div>
              <strong>${esc(a.title)}</strong>
              <div style="font-size:0.8rem;color:var(--muted);">Subject: ${esc(a.subject)} · Assigned: ${esc(a.created_at)} · ${a.questions.length} MCQs</div>
            </div>
            <div>
              ${
                a.result
                  ? `<span class="badge badge-success">Completed: ${a.result.score}/${a.result.total} (${a.result.percentage}%)</span>`
                  : `<button type="button" class="btn btn-primary btn-sm" onclick="openTopicAssessment('${esc(a.id)}')">Start Assessment →</button>`
              }
            </div>
          </div>`
            )
            .join("")
        : `<p style="color:var(--muted);margin:0;">${emptyMsg}</p>`;

    const dashEmptyMsg = studentAssessmentsCache.length > 0
      ? "✅ All caught up — no pending topic assessments!"
      : "No topic assessments assigned yet.";
    document.getElementById("stuDashAssessments").innerHTML = renderList(pending.slice(0, 4), dashEmptyMsg);
    if (typeof renderStudentTopicTestsGrouped === "function") {
      renderStudentTopicTestsGrouped(studentAssessmentsCache);
    } else {
      document.getElementById("stuAssessmentsList").innerHTML = renderList(studentAssessmentsCache);
    }
    renderStudentTopicPie(studentAssessmentsCache);
  } catch (err) {
    document.getElementById("stuAssessmentsList").innerHTML = `<p style="color:var(--muted);">${esc(err.message)}</p>`;
  }
}

function renderStudentTopicPie(assessments) {
  const host = document.getElementById("stuTopicPieBody");
  if (!host) return;
  const list = Array.isArray(assessments) ? assessments : [];
  if (!list.length) {
    host.innerHTML = `<p style="color:var(--muted);margin:0;">No topic assessments assigned yet. Your topic chart will appear here once your trainer assigns tests.</p>`;
    return;
  }

  const passed = [];
  const weak = [];
  const pending = [];
  for (const a of list) {
    if (!a.result) {
      pending.push(a);
    } else if (Number(a.result.percentage || 0) >= 60) {
      passed.push(a);
    } else {
      weak.push(a);
    }
  }

  // Order slices so Weak (red) topics stand out unmistakably next to Passed (green) and Pending (slate)
  const ordered = [
    ...weak.map((a) => ({ a, color: "#ef4444", state: "weak" })),
    ...passed.map((a) => ({ a, color: "#22c55e", state: "passed" })),
    ...pending.map((a) => ({ a, color: "#cbd5e1", state: "pending" })),
  ];
  const total = ordered.length;
  const cx = 88, cy = 88, r = 64, strokeW = 28;
  const circumference = 2 * Math.PI * r;
  const sliceLen = circumference / total;
  const gap = total > 1 ? 3 : 0;

  let offset = 0;
  const circles = ordered
    .map((item) => {
      const dash = Math.max(2, sliceLen - gap);
      const label = item.a.result
        ? `${item.a.title}: ${item.a.result.percentage}% (${item.state === "weak" ? "Weak" : "Passed"})`
        : `${item.a.title}: Pending`;
      const svgSeg = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${item.color}" stroke-width="${strokeW}" ` +
        `stroke-dasharray="${dash.toFixed(2)} ${(circumference - dash).toFixed(2)}" ` +
        `stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 ${cx} ${cy})">` +
        `<title>${esc(label)}</title></circle>`;
      offset += sliceLen;
      return svgSeg;
    })
    .join("");

  const renderPill = (item) => {
    const shortTitle = item.a.topic || item.a.title || "Topic";
    const practiceTopic = item.a.topic || item.a.subject || shortTitle;
    if (item.state === "weak") {
      return `<button type="button" class="topic-pill weak" style="cursor:pointer;border:none;font:inherit;" title="Click to practice ${esc(practiceTopic)}" onclick="openWeakTopicPractice(['${escJs(practiceTopic)}'])">🔴 ${esc(shortTitle)} (${item.a.result.percentage}%) ↻</button>`;
    }
    if (item.state === "passed") {
      return `<button type="button" class="topic-pill passed" style="cursor:pointer;border:none;font:inherit;" title="Click to review ${esc(practiceTopic)}" onclick="openWeakTopicPractice(['${escJs(practiceTopic)}'])">🟢 ${esc(shortTitle)} (${item.a.result.percentage}%)</button>`;
    }
    return `<span class="topic-pill pending">⚪ ${esc(shortTitle)}</span>`;
  };

  // Always show ALL weak (red) pills; cap non-weak pills cleanly so the pie chart never gets buried under 130 grey pills!
  const weakItems = ordered.filter((x) => x.state === "weak");
  const otherItems = ordered.filter((x) => x.state !== "weak");
  const visibleOther = otherItems.slice(0, weakItems.length ? 6 : 10);
  const hiddenOther = otherItems.slice(visibleOther.length);

  const pillsHtml =
    weakItems.map(renderPill).join("") +
    visibleOther.map(renderPill).join("") +
    (hiddenOther.length
      ? `<details style="width:100%;margin-top:8px;">
           <summary style="cursor:pointer;font-size:0.78rem;font-weight:700;color:#0a558c;user-select:none;">+ Show ${hiddenOther.length} more topic${hiddenOther.length === 1 ? "" : "s"}</summary>
           <div class="topic-slice-list" style="margin-top:8px;max-height:220px;overflow-y:auto;padding-right:4px;">${hiddenOther.map(renderPill).join("")}</div>
         </details>`
      : "");

  const statusMsg = weak.length
    ? `<div style="font-size:0.8rem;font-weight:700;color:#b91c1c;margin-bottom:6px;">Needs extra focus — click any red pill to practice:</div>`
    : passed.length
      ? `<div style="font-size:0.8rem;font-weight:700;color:#166534;margin-bottom:6px;">Great job! No weak topics across your completed tests.</div>`
      : `<div style="font-size:0.8rem;font-weight:600;color:var(--muted);margin-bottom:6px;">Take your first topic test to see your strengths &amp; weak areas here.</div>`;

  host.innerHTML = `
    <div class="topic-pie-layout">
      <div class="topic-pie-wrap">
        <svg viewBox="0 0 176 176" width="176" height="176" role="img" aria-label="Topic assessment performance pie chart">
          <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="#f1f5f9" stroke-width="${strokeW}" />
          ${circles}
        </svg>
        <div class="topic-pie-center">
          <strong>${total}</strong>
          <span>Topic${total === 1 ? "" : "s"}</span>
        </div>
      </div>
      <div class="topic-pie-details">
        <div class="topic-legend-row">
          <span class="topic-legend-chip"><span class="legend-dot" style="background:#ef4444;"></span>Weak (&lt;60%): ${weak.length}</span>
          <span class="topic-legend-chip"><span class="legend-dot" style="background:#22c55e;"></span>Passed: ${passed.length}</span>
          <span class="topic-legend-chip"><span class="legend-dot" style="background:#cbd5e1;"></span>Pending: ${pending.length}</span>
        </div>
        ${statusMsg}
        <div class="topic-slice-list">${pillsHtml}</div>
      </div>
    </div>`;
}

function renderFunnelBar(counts) {
  const host = document.getElementById("stuFunnelBar");
  if (!host) return;
  const c = counts || {};
  const steps = [
    { key: "Viewed", label: "Viewed", cls: "" },
    { key: "Prep Opened", label: "Prep Opened", cls: "" },
    { key: "Assessment Taken", label: "Assessed", cls: "" },
    { key: "Applied", label: "Applied", cls: "active" },
    { key: "Shortlisted", label: "Shortlisted", cls: "active" },
    { key: "Interview", label: "Interview", cls: "active" },
    { key: "Offered", label: "Offered", cls: "highlight" },
  ];
  host.innerHTML = steps
    .map((s) => {
      const val = Number(c[s.key] || 0);
      return `<div class="funnel-step ${val > 0 ? s.cls || "active" : ""}"><strong>${val}</strong><span>${esc(s.label)}</span></div>`;
    })
    .join("");
}

async function updateApplicationStage(selectEl, appId) {
  const status = selectEl.value;
  const prevStatus = selectEl.dataset.prev || "Applied";
  selectEl.disabled = true;
  try {
    await apiFetch("/api/student/application-status", {
      method: "POST",
      body: JSON.stringify({ id: Number(appId), status }),
    });
    selectEl.dataset.prev = status;
    const fData = await apiFetch("/api/student/funnel").catch(() => null);
    if (fData && fData.counts) renderFunnelBar(fData.counts);
  } catch (err) {
    selectEl.value = prevStatus;
    alert("Could not update stage: " + err.message);
  } finally {
    selectEl.disabled = false;
  }
}

async function loadStudentApplications() {
  try {
    const [data, funnelData] = await Promise.all([
      apiFetch("/api/student/applications"),
      apiFetch("/api/student/funnel").catch(() => ({ counts: {} })),
    ]);
    const apps = data.applications || [];
    const scores = data.assessments || [];
    _stuScoresCache = scores;
    document.getElementById("stuKpiApplied").textContent = apps.length;
    document.getElementById("stuKpiAvgScore").textContent = scores.length
      ? `${Math.round(scores.reduce((acc, x) => acc + Number(x.percentage || 0), 0) / scores.length)}%`
      : "—";
    renderStudentTopicSummary();
    renderStudentTestChart("topic");
    renderStudentTestChart("job");
    renderFunnelBar(funnelData?.counts || { Applied: apps.length });

    const stageOptions = ["Applied", "Shortlisted", "Interview", "Offered", "Rejected"];
    document.getElementById("stuAppsBody").innerHTML = apps.length
      ? apps.map((a) => {
          const curSt = stageOptions.includes(a.status) ? a.status : "Applied";
          const stageCell = a.id
            ? `<select class="app-stage-select" data-prev="${esc(curSt)}" onchange="updateApplicationStage(this, ${Number(a.id)})">${stageOptions.map((st) => `<option value="${st}"${st === curSt ? " selected" : ""}>${st}</option>`).join("")}</select>`
            : `<span class="badge badge-info">${esc(a.status || "Applied")}</span>`;
          return `<tr><td>${esc(a.applied_at)}</td><td><strong>${esc(a.job_title)}</strong></td><td>${esc(a.company)}</td><td>${stageCell}</td><td>${a.proof_url ? `<a target="_blank" href="${esc(a.proof_url)}">View Proof ↗</a>` : "—"}</td></tr>`;
        }).join("")
      : `<tr><td colspan="5" style="color:var(--muted);">No tracked applications yet.</td></tr>`;

    const topicScores = scores.filter((s) => String(s.type || "").toLowerCase() !== "job");
    const jobScores = scores.filter((s) => String(s.type || "").toLowerCase() === "job");
    const topicBadge = document.getElementById("stuTopicScoresCount");
    const jobBadge = document.getElementById("stuJobScoresCount");
    if (topicBadge) topicBadge.textContent = topicScores.length;
    if (jobBadge) jobBadge.textContent = jobScores.length;

    const renderScoreRows = (list, emptyMsg) =>
      list.length
        ? list
            .map(
              (s) =>
                `<tr><td>${esc(s.submitted_at)}</td><td><strong>${esc(s.title)}</strong></td><td>${esc(s.topic_or_company)}</td><td>${s.score}/${s.total} (${s.percentage}%)</td><td><span class="badge ${s.percentage >= 60 ? "badge-success" : "badge-warn"}">${esc(s.status)}</span></td></tr>`
            )
            .join("")
        : `<tr><td colspan="5" style="color:var(--muted);">${emptyMsg}</td></tr>`;

    const topicBody = document.getElementById("stuTopicScoresBody");
    const jobBody = document.getElementById("stuJobScoresBody");
    const jobTestBody = document.getElementById("stuJobTestScoresBody");
    const jobTestCount = document.getElementById("stuJobTestScoresCount");
    if (topicBody) topicBody.innerHTML = renderScoreRows(topicScores, "No topic assessments completed yet.");
    if (jobBody) jobBody.innerHTML = renderScoreRows(jobScores, "No job assessments completed yet.");
    if (jobTestBody) jobTestBody.innerHTML = renderScoreRows(jobScores, "No job assessments completed yet. Pick any active job below to practice!");
    if (jobTestCount) jobTestCount.textContent = jobScores.length;
    renderAvailableJobTests();
  } catch { /* ignore */ }
}

// =========================================================
// SHARED ASSESSMENT MODAL (Job & Topic MCQs)
// =========================================================
async function openTopicAssessment(assessmentId) {
  let asm = studentAssessmentsCache.find((a) => a.id === assessmentId);
  if (!asm) {
    await loadStudentAssessments();
    asm = studentAssessmentsCache.find((a) => a.id === assessmentId);
  }
  if (!asm) {
    alert("This assessment is still syncing or unavailable. Please click Refresh Data and try again.");
    return;
  }
  activeAssessmentCtx = {
    assessment_id: asm.id,
    assessment_type: "Topic",
    title: asm.title,
    topic_or_company: asm.subject,
    questions: asm.questions,
  };
  renderAssessmentModal(asm.title, `${asm.subject} · ${asm.questions.length} MCQs`, asm.questions);
}

async function openJobAssessment(btn) {
  const title = btn.dataset.title || "Fresher Role";
  const company = btn.dataset.company || "Company";
  const applyUrl = btn.dataset.url || "";
  const skills = btn.dataset.skills || "";
  renderAssessmentModal(`${title} — Assessment`, company, []);
  document.getElementById("assessBody").innerHTML = `<p style="color:var(--muted);">Loading assessment questions...</p>`;
  try {
    const data = await apiFetch("/api/assessment", {
      method: "POST",
      body: JSON.stringify({ apply_url: applyUrl, title, company, skills }),
    });
    activeAssessmentCtx = {
      assessment_id: `JOB_${Date.now()}`,
      assessment_type: "Job",
      title: `${title} (${company})`,
      topic_or_company: company,
      apply_url: applyUrl,
      questions: data.questions || [],
    };
    renderAssessmentModal(title, `${company} · ${activeAssessmentCtx.questions.length} MCQs`, activeAssessmentCtx.questions);
  } catch (err) {
    document.getElementById("assessBody").innerHTML = `<div class="alert alert-err show">${esc(err.message)}</div>`;
  }
}

function renderAssessmentModal(title, subtitle, questions) {
  document.getElementById("assessTitle").textContent = title;
  document.getElementById("assessSubtitle").textContent = subtitle;
  document.getElementById("assessScoreBanner").className = "alert";
  document.getElementById("assessmentModal").classList.remove("hidden");
  if (!questions.length) {
    document.getElementById("assessFooter").classList.add("hidden");
    return;
  }
  document.getElementById("assessFooter").classList.remove("hidden");
  const subBtn = document.getElementById("assessSubmitBtn");
  if (subBtn) {
    subBtn.classList.remove("hidden");
    subBtn.disabled = false;
    subBtn.textContent = "Submit Assessment";
    subBtn.onclick = submitAssessment;
  }
  document.getElementById("assessPracticeRefreshBtn")?.classList.add("hidden");
  document.getElementById("assessPracticeScore")?.classList.add("hidden");
  document.getElementById("assessBody").innerHTML = questions
    .map(
      (q, qi) => `
    <div class="mcq-block" id="mcq_${qi}">
      ${q.topic ? `<span class="mcq-topic-tag">${esc(q.topic)}</span>` : ""}
      <div style="font-weight:700;margin-bottom:6px;">Q${qi + 1}. ${esc(q.q)}</div>
      ${q.options
        .map(
          (opt, oi) => `<label class="mcq-opt" id="mcq_${qi}_opt_${oi}"><input type="radio" name="mcq_ans_${qi}" value="${oi}" style="width:auto;" /> ${esc(opt)}</label>`
        )
        .join("")}
      <div id="mcq_exp_${qi}" class="hidden"></div>
    </div>`
    )
    .join("");
}

async function submitAssessment() {
  if (!activeAssessmentCtx) return;
  const ctx = activeAssessmentCtx;
  const qs = ctx.questions;
  const unanswered = qs.filter((_, qi) => !document.querySelector(`input[name="mcq_ans_${qi}"]:checked`)).length;
  if (unanswered > 0 && !confirm(`You still have ${unanswered} unanswered question(s) out of ${qs.length}. Submit anyway?`)) {
    return;
  }
  const submitBtn = document.getElementById("assessSubmitBtn");
  if (submitBtn && submitBtn.disabled) return;
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = "Submitting...";
  }
  let score = 0;
  qs.forEach((q, qi) => {
    const picked = document.querySelector(`input[name="mcq_ans_${qi}"]:checked`);
    const pickedIdx = picked ? Number(picked.value) : -1;
    const isCorrect = pickedIdx === q.answer;
    const block = document.getElementById(`mcq_${qi}`);
    if (isCorrect) {
      score++;
      if (block) block.style.borderColor = "#22c55e";
    } else if (block) {
      block.style.borderColor = "#ef4444";
    }
    q.options.forEach((_, oi) => {
      const lbl = document.getElementById(`mcq_${qi}_opt_${oi}`);
      if (!lbl) return;
      const inp = lbl.querySelector("input");
      if (inp) inp.disabled = true;
      if (oi === q.answer) lbl.classList.add("opt-correct");
      else if (oi === pickedIdx && !isCorrect) lbl.classList.add("opt-wrong");
    });
    const expEl = document.getElementById(`mcq_exp_${qi}`);
    if (expEl) {
      expEl.className = `practice-exp-box ${isCorrect ? "correct" : "wrong"}`;
      const prefix = isCorrect ? "✓ Correct!" : `✗ Correct answer: ${q.options[q.answer] || "Option " + (q.answer + 1)}`;
      expEl.innerHTML = `<strong>${esc(prefix)}</strong>${q.explanation ? ` — ${esc(q.explanation)}` : ""}`;
    }
  });
  const pct = Math.round((score / qs.length) * 100);
  const statusLabel = pct >= 60 ? "Passed" : "Needs Review";

  let saveErr = "";
  try {
    await apiFetch("/api/student/submit-assessment", {
      method: "POST",
      body: JSON.stringify({
        assessment_id: ctx.assessment_id,
        assessment_type: ctx.assessment_type,
        title: ctx.title,
        topic_or_company: ctx.topic_or_company,
        apply_url: ctx.apply_url || "",
        score,
        total: qs.length,
      }),
    });
  } catch (err) {
    saveErr = err?.message || "Could not save score to server.";
  }

  // Refresh lists so new score immediately reflects in Scores & Job Tests
  await Promise.allSettled([loadStudentAssessments(), loadStudentApplications()]);

  const isJob = String(ctx.assessment_type || "").toLowerCase() === "job";
  if (saveErr) {
    showAlert("assessScoreBanner", `Scored ${score} / ${qs.length} (${pct}%) — Score NOT saved: ${saveErr}. Review the answers below.`, true);
  } else {
    showAlert("assessScoreBanner", `${pct >= 60 ? "🎉" : "📝"} Scored ${score} / ${qs.length} (${pct}%) — ${statusLabel}. Review each question and explanation below.`, pct < 60);
  }

  if (submitBtn) {
    submitBtn.disabled = false;
    submitBtn.textContent = isJob ? "Done — View Job Tests" : "Done — View Scores";
    submitBtn.onclick = () => {
      closeAssessmentModal();
      switchPortalTab("student", isJob ? "jobtests" : "applications");
    };
  }

  const bannerId = isJob ? "stuJobTestResultBanner" : "stuAppsResultBanner";
  const banner = document.getElementById(bannerId);
  if (banner) {
    banner.className = `alert show ${saveErr ? "alert-err" : pct >= 60 ? "alert-ok" : "alert-warn"}`;
    banner.innerHTML =
      `<div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">` +
      `<span><strong>${saveErr ? "⚠️ Score not saved:" : pct >= 60 ? "🎉 Assessment Passed:" : "📝 Assessment Submitted:"}</strong> ` +
      `${esc(ctx.title)} — <strong>${score} / ${qs.length} (${pct}%)</strong>` +
      `${saveErr ? ` (${esc(saveErr)})` : ` · ${statusLabel}`}</span>` +
      `<button type="button" aria-label="Dismiss" style="border:none;background:transparent;font-weight:800;cursor:pointer;color:inherit;" onclick="this.closest('#${bannerId}').className='alert'">✕</button>` +
      `</div>`;
  }
}

function renderAvailableJobTests() {
  const host = document.getElementById("stuAvailJobTests");
  if (!host) return;
  const jobs = (studentJobsCache || []).slice(0, 18);
  if (!jobs.length) {
    host.innerHTML = `<p style="color:var(--muted);margin:0;">No active 72h jobs loaded yet.</p>`;
    return;
  }
  host.innerHTML = jobs
    .map((j) => `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;padding:10px 12px;border:1px solid var(--border);border-radius:11px;background:#f8fafc;">
        <div style="min-width:0;">
          <strong style="font-size:0.88rem;">${esc(j.title)}</strong>
          <div style="font-size:0.76rem;color:var(--muted);">${esc(j.company)} · ${esc(j.tech_category || "Fresher")}</div>
        </div>
        <button type="button" class="btn btn-primary btn-sm"
          data-url="${esc(j.apply_url || "")}"
          data-title="${esc(j.title || "")}"
          data-company="${esc(j.company || "")}"
          data-skills="${esc(j.required_skills || j.tech_category || "")}"
          onclick="openJobAssessment(this)">Start Test →</button>
      </div>`)
    .join("");
}

function closeAssessmentModal() {
  document.getElementById("assessmentModal").classList.add("hidden");
}

// =========================================================
// 4.3 ADAPTIVE WEAK-TOPIC PRACTICE QUIZ (Instant Feedback)
// =========================================================
let activePracticeState = { questions: [], answered: {} };

async function openWeakTopicPractice(explicitTopics = null) {
  const customList = Array.isArray(explicitTopics) ? explicitTopics.map((t) => String(t || "").trim()).filter(Boolean) : [];
  const isSingleTopic = customList.length === 1;
  const modalTitle = isSingleTopic ? `🎯 ${customList[0]} — Practice MCQ Test` : "🎯 Adaptive Weak-Topic Practice";
  const loadMsg = isSingleTopic
    ? `Setting up a targeted ${esc(customList[0])} MCQ practice test...`
    : "Building a personalized practice set from your weak topics...";
  renderAssessmentModal(modalTitle, "Loading targeted questions...", []);
  document.getElementById("assessBody").innerHTML = `<p style="color:var(--muted);">${loadMsg}</p>`;
  document.getElementById("assessFooter").classList.add("hidden");
  try {
    const data = await apiFetch("/api/student/practice-weak-topics", {
      method: "POST",
      body: JSON.stringify({ count: 10, topics: customList }),
    });
    const qs = data.questions || [];
    if (!qs.length) {
      document.getElementById("assessBody").innerHTML = `<div class="alert alert-warn show">No practice questions are available yet for ${isSingleTopic ? esc(customList[0]) : "your topics"}. Complete a topic assessment or check back once the Question Bank syncs.</div>`;
      return;
    }
    activePracticeState = { questions: qs, answered: {} };
    const topicsLabel = (data.topics || []).join(", ");
    const subtitle = `${isSingleTopic ? "Topic Prep" : (data.weak_detected ? "Weak Areas" : "Focus Topics")}: ${topicsLabel} · ${qs.length} MCQs (Untimed & Unscored)`;
    document.getElementById("assessTitle").textContent = modalTitle;
    document.getElementById("assessSubtitle").textContent = subtitle;
    document.getElementById("assessScoreBanner").className = "alert alert-ok show";
    document.getElementById("assessScoreBanner").textContent = "Click any option to see instant feedback and explanation. Practice sessions do not affect your graded scores.";

    document.getElementById("assessBody").innerHTML = qs
      .map(
        (q, qi) => `
      <div class="mcq-block" id="pmcq_${qi}">
        ${q.topic ? `<span class="mcq-topic-tag">${esc(q.topic)}</span>` : ""}
        <div style="font-weight:700;margin-bottom:6px;">Q${qi + 1}. ${esc(q.q)}</div>
        ${q.options
          .map(
            (opt, oi) => `<label class="mcq-opt" id="pmcq_${qi}_opt_${oi}" onclick="answerPracticeMcq(${qi}, ${oi})" style="cursor:pointer;">
              <input type="radio" name="pmcq_ans_${qi}" value="${oi}" style="width:auto;" /> ${esc(opt)}
            </label>`
          )
          .join("")}
        <div id="pmcq_exp_${qi}" class="hidden"></div>
      </div>`
      )
      .join("");

    document.getElementById("assessFooter").classList.remove("hidden");
    document.getElementById("assessSubmitBtn").classList.add("hidden");
    document.getElementById("assessPracticeRefreshBtn")?.classList.remove("hidden");
    const scEl = document.getElementById("assessPracticeScore");
    if (scEl) {
      scEl.classList.remove("hidden");
      scEl.textContent = `Practice Progress: 0 / ${qs.length} answered`;
    }
  } catch (err) {
    document.getElementById("assessBody").innerHTML = `<div class="alert alert-err show">${esc(err.message)}</div>`;
  }
}

function answerPracticeMcq(qi, pickedIdx) {
  const q = activePracticeState.questions[qi];
  if (!q || qi in activePracticeState.answered) return;
  const isCorrect = Number(pickedIdx) === Number(q.answer);
  activePracticeState.answered[qi] = isCorrect;

  // Lock radios & highlight right/wrong
  q.options.forEach((_, oi) => {
    const lbl = document.getElementById(`pmcq_${qi}_opt_${oi}`);
    if (!lbl) return;
    const inp = lbl.querySelector("input");
    if (inp) inp.disabled = true;
    if (oi === Number(q.answer)) lbl.classList.add("opt-correct");
    else if (oi === Number(pickedIdx) && !isCorrect) lbl.classList.add("opt-wrong");
  });

  const block = document.getElementById(`pmcq_${qi}`);
  if (block) block.style.borderColor = isCorrect ? "#22c55e" : "#ef4444";

  const expEl = document.getElementById(`pmcq_exp_${qi}`);
  if (expEl) {
    expEl.className = `practice-exp-box ${isCorrect ? "correct" : "wrong"}`;
    const prefix = isCorrect ? "✓ Correct!" : `✗ Correct answer: ${q.options[q.answer] || "Option " + (q.answer + 1)}`;
    expEl.innerHTML = `<strong>${esc(prefix)}</strong>${q.explanation ? ` — ${esc(q.explanation)}` : ""}`;
  }

  const total = activePracticeState.questions.length;
  const vals = Object.values(activePracticeState.answered);
  const right = vals.filter(Boolean).length;
  const scEl = document.getElementById("assessPracticeScore");
  if (scEl) scEl.textContent = `Practice Score: ${right} / ${vals.length} correct (${vals.length}/${total} answered)`;
}

// =========================================================
// WEEKLY ANONYMOUS FEEDBACK
// =========================================================
async function loadStudentFeedbackStatus() {
  const badge = document.getElementById("stuFbWeekBadge");
  const doneBanner = document.getElementById("stuFbDoneBanner");
  const form = document.getElementById("stuFeedbackForm");
  try {
    const data = await apiFetch("/api/student/feedback-status");
    if (badge) badge.textContent = `${data.week_key || "This Week"} · 100% Anonymous`;
    if (data.submitted) {
      if (doneBanner) {
        doneBanner.textContent = `Thank you! You already submitted anonymous feedback for ${data.week_key} (${data.batch_name || "your batch"}).`;
        doneBanner.className = "alert alert-ok show";
      }
      if (form) form.classList.add("hidden");
    } else {
      if (doneBanner) doneBanner.className = "alert";
      if (form) form.classList.remove("hidden");
    }
  } catch { /* ignore */ }
}

document.getElementById("stuFeedbackForm")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  clearAlert("stuFbFeedback");
  const btn = document.getElementById("stuFbSubmitBtn");
  btn.disabled = true;
  btn.textContent = "Submitting...";
  try {
    const res = await apiFetch("/api/student/feedback", {
      method: "POST",
      body: JSON.stringify({
        q_concepts: Number(document.getElementById("fbConcepts").value),
        q_explanation: Number(document.getElementById("fbExplanation").value),
        q_practicals: Number(document.getElementById("fbPracticals").value),
        q_doubts: Number(document.getElementById("fbDoubts").value),
        q_theory_pct: Number(document.getElementById("fbTheoryPct").value),
        q_interview_qns: Number(document.getElementById("fbInterviewQns").value),
        q_on_time: Number(document.getElementById("fbOnTime").value),
        suggestions: document.getElementById("fbSuggestions").value.trim(),
      }),
    });
    showAlert("stuFbFeedback", res.message);
    e.target.reset();
    loadStudentFeedbackStatus();
  } catch (err) {
    showAlert("stuFbFeedback", err.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = "Submit Anonymous Feedback";
  }
});

// =========================================================
// STUDENT: TOPIC-WISE SUMMARY, FILTER & SORTABLE BAR CHARTS
// =========================================================
let _stuScoresCache = [];
let _stuCustomAsmCache = [];

function getTopicKeyFromScore(s) {
  const raw = String(s.topic_or_company || s.title || "General").trim();
  if (String(s.type || "").toLowerCase() === "job") return raw || "Company";
  // Split "Course — Main Topic" or "Course - Main Topic" cleanly to group by subject/topic
  const main = raw.split(/\s+[—–-]\s+/)[0].trim();
  return main || raw || "General";
}

function buildGroupedTestStats(list) {
  const map = new Map();
  for (const s of list) {
    const key = getTopicKeyFromScore(s);
    if (!map.has(key)) map.set(key, { name: key, count: 0, totalPct: 0, best: 0, items: [] });
    const g = map.get(key);
    const pct = Math.round(Number(s.percentage || 0));
    g.count++;
    g.totalPct += pct;
    if (pct > g.best) g.best = pct;
    g.items.push(s);
  }
  return [...map.values()].map((g) => ({
    ...g,
    avg: Math.round(g.totalPct / Math.max(1, g.count)),
  }));
}

function renderStudentTopicSummary() {
  const host = document.getElementById("stuTopicSummaryBody");
  const sel = document.getElementById("stuTopicFilterSelect");
  if (!host) return;
  const topicScores = _stuScoresCache.filter((s) => String(s.type || "").toLowerCase() !== "job");
  const groups = buildGroupedTestStats(topicScores).sort((a, b) => b.avg - a.avg);

  if (sel) {
    const prev = sel.value;
    sel.innerHTML = `<option value="">All Topics / Subjects (${groups.length})</option>` +
      groups.map((g) => `<option value="${esc(g.name)}">${esc(g.name)} (${g.count} test${g.count === 1 ? "" : "s"} · ${g.avg}%)</option>`).join("");
    if (groups.some((g) => g.name === prev)) sel.value = prev;
  }

  if (!groups.length) {
    host.innerHTML = `<p style="color:var(--muted);margin:0;font-size:0.84rem;">Complete any topic test to see your individual score for Python, SQL, Java, Web Dev, and more.</p>`;
    return;
  }

  const chosen = sel ? sel.value : "";
  const shown = chosen ? groups.filter((g) => g.name === chosen) : groups;
  host.innerHTML = `<div class="stu-topic-sum-grid">${shown.map((g) => {
    const tone = g.avg >= 75 ? "#10b981" : g.avg >= 55 ? "#0ea5e9" : "#f59e0b";
    const toneBg = g.avg >= 75 ? "#ecfdf5" : g.avg >= 55 ? "#f0f9ff" : "#fffbeb";
    return `
      <div class="stu-topic-sum-card" style="background:${toneBg};border-color:${tone}40;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
          <strong style="font-size:0.9rem;">${esc(g.name)}</strong>
          <span style="font-size:1.1rem;font-weight:800;color:${tone};">${g.avg}%</span>
        </div>
        <div class="stu-bar-track"><div class="stu-bar-fill" style="width:${Math.max(4, g.avg)}%;background:${tone};"></div></div>
        <div style="font-size:0.74rem;color:var(--muted);">${g.count} test${g.count === 1 ? "" : "s"} taken · Best: <strong>${g.best}%</strong></div>
      </div>`;
  }).join("")}</div>`;
}

function renderStudentTestChart(kind) {
  const isJob = kind === "job";
  const host = document.getElementById(isJob ? "stuJobChartBody" : "stuTopicChartBody");
  const sortEl = document.getElementById(isJob ? "stuJobChartSort" : "stuTopicChartSort");
  if (!host) return;

  const filtered = _stuScoresCache.filter((s) =>
    isJob ? String(s.type || "").toLowerCase() === "job" : String(s.type || "").toLowerCase() !== "job"
  );
  if (!filtered.length) {
    host.innerHTML = `<p style="color:var(--muted);margin:0;font-size:0.84rem;">${isJob ? "Complete any job test below to see your company/role chart here." : "Complete any topic test below to see your subject-wise chart here."}</p>`;
    return;
  }

  const sortMode = sortEl?.value || "score_desc";
  const groups = buildGroupedTestStats(filtered).sort((a, b) => {
    if (sortMode === "score_asc") return a.avg - b.avg;
    if (sortMode === "count_desc") return b.count - a.count || b.avg - a.avg;
    if (sortMode === "name_asc") return a.name.localeCompare(b.name);
    return b.avg - a.avg;
  });

  const rowsHtml = groups.map((g) => {
    const color = g.avg >= 75 ? "#10b981" : g.avg >= 55 ? "#0ea5e9" : "#f59e0b";
    return `
      <div class="stu-chart-row">
        <div class="stu-chart-label" title="${esc(g.name)}">${esc(g.name)}</div>
        <div class="stu-chart-bar-wrap">
          <div class="stu-chart-bar" style="width:${Math.max(5, g.avg)}%;background:${color};"></div>
        </div>
        <div class="stu-chart-val"><strong>${g.avg}%</strong> <span>(${g.count})</span></div>
      </div>`;
  }).join("");

  const overall = Math.round(filtered.reduce((a, x) => a + Number(x.percentage || 0), 0) / filtered.length);
  host.innerHTML = `
    <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin-bottom:10px;font-size:0.78rem;color:var(--muted);">
      <span><strong>${groups.length}</strong> ${isJob ? "role/company group" : "subject"}${groups.length === 1 ? "" : "s"}</span>
      <span><strong>${filtered.length}</strong> completed test${filtered.length === 1 ? "" : "s"}</span>
      <span>Overall: <strong>${overall}%</strong></span>
    </div>
    <div class="stu-chart-list">${rowsHtml}</div>`;
}

// =========================================================
// STUDENT: CUSTOM PROJECT / FILE-UPLOAD ASSESSMENTS
// =========================================================
async function loadStudentCustomAssessments() {
  const host = document.getElementById("stuCustomAsmList");
  const badge = document.getElementById("stuCustomAsmCount");
  if (!host) return;
  try {
    const data = await apiFetch("/api/student/custom-assessments");
    _stuCustomAsmCache = data.assessments || [];
    if (badge) badge.textContent = _stuCustomAsmCache.length;
    if (!_stuCustomAsmCache.length) {
      host.innerHTML = `<p style="color:var(--muted);margin:0;font-size:0.84rem;">No custom project or file-upload assessments assigned to your batch yet.</p>`;
      return;
    }
    host.innerHTML = _stuCustomAsmCache.map((a) => {
      const sub = a.submission || null;
      const isRev = sub && String(sub.status || "").toLowerCase() === "reviewed";
      const badgeHtml = isRev
        ? `<span class="badge badge-success">Reviewed${sub.score !== null && sub.score !== undefined ? ` · ${sub.score}/${Number(sub.max_score || a.max_score || 100)}` : ""}</span>`
        : sub
          ? `<span class="badge badge-info">Submitted</span>`
          : `<span class="badge badge-warn">Pending Upload</span>`;
      const dueTxt = a.due_date ? `Due: ${esc(a.due_date)}` : "Flexible deadline";
      const fileLinks = sub ? [
        sub.file_url && /^https?:\/\//i.test(sub.file_url) ? `<a href="${esc(sub.file_url)}" target="_blank" rel="noopener" class="btn btn-outline btn-sm">↗ My Uploaded File</a>` : "",
        sub.external_url && /^https?:\/\//i.test(sub.external_url) ? `<a href="${esc(sub.external_url)}" target="_blank" rel="noopener" class="btn btn-outline btn-sm">🔗 My Project Link</a>` : "",
      ].filter(Boolean).join("") : "";
      const fbHtml = isRev && sub.faculty_feedback
        ? `<div style="margin-top:8px;padding:7px 10px;border-radius:8px;background:#ecfdf5;border:1px solid #a7f3d0;font-size:0.8rem;color:#065f46;"><strong>Trainer Feedback:</strong> ${esc(sub.faculty_feedback)}</div>`
        : "";
      return `
        <div class="custom-asm-card">
          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap;">
            <div style="min-width:0;flex:1;">
              <strong style="font-size:0.95rem;">${esc(a.title)}</strong>
              <div style="font-size:0.76rem;color:var(--muted);margin-top:2px;">${a.course_name ? `${esc(a.course_name)} · ` : ""}${dueTxt} · Max ${Number(a.max_score || 100)} pts · By ${esc(a.faculty_name || "Trainer")}</div>
              <div style="font-size:0.82rem;color:#334155;margin-top:6px;white-space:pre-wrap;">${esc(a.description)}</div>
              ${fbHtml}
            </div>
            <div style="display:flex;flex-direction:column;align-items:flex-end;gap:6px;">
              ${badgeHtml}
              <div style="display:flex;gap:6px;flex-wrap:wrap;">
                ${fileLinks}
                <button type="button" class="btn btn-primary btn-sm" onclick="openStuCustomSubmitModal('${escJs(a.id)}')">${sub ? "↻ Update Upload" : "📤 Upload Work"}</button>
              </div>
            </div>
          </div>
        </div>`;
    }).join("");
  } catch (err) {
    host.innerHTML = `<p style="color:var(--muted);margin:0;font-size:0.84rem;">${esc(err.message)}</p>`;
  }
}

function openStuCustomSubmitModal(asmId) {
  const a = _stuCustomAsmCache.find((x) => x.id === asmId);
  if (!a) return;
  document.getElementById("scsAsmId").value = a.id;
  document.getElementById("scsTitle").textContent = `📤 ${a.title}`;
  document.getElementById("scsMeta").textContent = `${a.course_name ? `${a.course_name} · ` : ""}${a.due_date ? `Due: ${a.due_date} · ` : ""}Max ${Number(a.max_score || 100)} pts`;
  document.getElementById("scsDesc").textContent = a.description || "";
  document.getElementById("scsFileInput").value = "";
  document.getElementById("scsExtUrl").value = a.submission?.external_url || "";
  document.getElementById("scsNote").value = a.submission?.student_note || "";
  clearAlert("scsFeedback");
  document.getElementById("stuCustomSubmitModal")?.classList.remove("hidden");
}

function closeStuCustomSubmitModal() {
  document.getElementById("stuCustomSubmitModal")?.classList.add("hidden");
}

document.getElementById("scsForm")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  clearAlert("scsFeedback");
  const btn = document.getElementById("scsSubmitBtn");
  const file = document.getElementById("scsFileInput")?.files?.[0] || null;
  const externalUrl = document.getElementById("scsExtUrl").value.trim();
  const note = document.getElementById("scsNote").value.trim();
  const asmId = document.getElementById("scsAsmId").value.trim();

  if (!file && !externalUrl) {
    showAlert("scsFeedback", "Please choose a file (.zip, .pdf, doc, etc.) or paste a project link.", true);
    return;
  }
  if (file && file.size > 8 * 1024 * 1024) {
    showAlert("scsFeedback", "File exceeds 8 MB. Upload large zips to Google Drive/GitHub and paste the link instead.", true);
    return;
  }

  if (btn) { btn.disabled = true; btn.textContent = "Uploading..."; }
  try {
    let payload = { assessment_id: asmId, external_url: externalUrl, student_note: note };
    if (file) {
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(new Error("Could not read file."));
        reader.readAsDataURL(file);
      });
      payload = {
        ...payload,
        file_name: file.name,
        mime_type: file.type || "application/octet-stream",
        base64: dataUrl,
      };
    }
    const res = await apiFetch("/api/student/custom-assessments/submit", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    showAlert("scsFeedback", res.message);
    await loadStudentCustomAssessments();
    setTimeout(() => closeStuCustomSubmitModal(), 900);
  } catch (err) {
    showAlert("scsFeedback", err.message, true);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = "📤 Submit Work"; }
  }
});


