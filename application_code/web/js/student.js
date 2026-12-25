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

async function refreshStudentAll() {
  await Promise.all([loadGeofenceStatus("student", true), loadHotTopics("stu", false), loadStudentJobs(), loadStudentAssessments(), loadStudentApplications()]);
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
      renderStudentProfile(data.student);
    }
    showAlert("stuProfileFeedback", data.message || "Profile updated successfully!");
  } catch (err) {
    showAlert("stuProfileFeedback", err.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = "💾 Save Profile Changes";
  }
});

async function loadStudentJobs() {
  try {
    const data = await apiFetch("/api/jobs?scope=student");
    studentJobsCache = data.jobs || [];
    document.getElementById("studentCountBadge").textContent = studentJobsCache.length;
    document.getElementById("stuKpiJobs").textContent = studentJobsCache.length;
    document.getElementById("studentUpdatedAt").textContent = data.updated_at ? `Updated: ${new Date(data.updated_at).toLocaleString()}` : "";

    const cities = [...new Set(studentJobsCache.map((j) => j.location).filter(Boolean))].sort();
    const roles = [...new Set(studentJobsCache.map((j) => j.tech_category).filter(Boolean))].sort();
    document.getElementById("stuCityFilter").innerHTML = `<option value="">All Cities</option>${cities.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join("")}`;
    document.getElementById("stuRoleFilter").innerHTML = `<option value="">All Roles</option>${roles.map((r) => `<option value="${esc(r)}">${esc(r)}</option>`).join("")}`;

    renderStudentCards();
    document.getElementById("stuDashJobsPreview").innerHTML = studentJobsCache.length
      ? studentJobsCache
          .slice(0, 4)
          .map((j) => {
            const initial = (j.company || j.title || "Q").trim().charAt(0).toUpperCase();
            return `
              <div class="job-mini-card">
                <div class="job-mini-left">
                  <div class="job-mini-logo">${esc(initial)}</div>
                  <div style="min-width:0;">
                    <div class="job-mini-title">${esc(j.title)}</div>
                    <div class="job-mini-meta">${esc(j.company || "Company")} · ${esc(j.location || "India")}</div>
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
  return `
    <div class="job-card">
      <div>
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:6px;">
          <span class="badge badge-info">${esc(j.tech_category || "Fresher")}</span>
          ${j.is_new ? '<span class="badge badge-success">NEW</span>' : ""}
        </div>
        <h3>${esc(j.title)}</h3>
        <div class="job-company">${esc(j.company)}</div>
        <div class="job-meta">📍 ${esc(j.location || "India")} · 💼 ${esc(j.experience_range || "Fresher")}</div>
      </div>
      <div class="job-actions">
        <a class="btn-card" target="_blank" rel="noopener" href="${esc(j.apply_url)}"
           data-sheet-id="${esc(j.applicant_sheet_id || "")}"
           data-title="${esc(j.title || "")}"
           data-company="${esc(j.company || "")}"
           data-url="${esc(j.apply_url || "")}"
           onclick="trackJobApply(this)">Apply Now ↗</a>
        ${j.prep_url ? `<a class="btn-card" target="_blank" rel="noopener" href="${esc(j.prep_url)}">Interview Prep 📄</a>` : `<span class="btn-card" style="opacity:0.5;cursor:default;">Prep N/A</span>`}
        <label class="btn-card" style="margin:0;">
          <span class="proof-btn-label">Upload Proof 📸</span>
          <input type="file" accept="image/*" class="hidden"
                 data-company="${esc(j.company || "")}"
                 data-title="${esc(j.title || "")}"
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
  const filtered = studentJobsCache.filter((j) => {
    if (city && j.location !== city) return false;
    if (role && j.tech_category !== role) return false;
    if (q && !`${j.title} ${j.company} ${j.required_skills}`.toLowerCase().includes(q)) return false;
    return true;
  });
  document.getElementById("studentCardsGrid").innerHTML = filtered.length
    ? filtered.map(buildJobCardHtml).join("")
    : `<div class="panel-card" style="grid-column:1/-1;text-align:center;color:var(--muted);">No matching jobs found.</div>`;
}

async function trackJobApply(el) {
  try {
    await apiFetch("/api/track-apply", {
      method: "POST",
      body: JSON.stringify({
        sheet_id: el.dataset.sheetId || "",
        title: el.dataset.title || "",
        company: el.dataset.company || "",
        apply_url: el.dataset.url || "",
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
          mimeType: file.type || "image/png",
          base64,
        }),
      });
      if (labelSpan) labelSpan.textContent = "Proof Uploaded ✓";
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

  const pillsHtml = ordered
    .map((item) => {
      const shortTitle = item.a.topic || item.a.title || "Topic";
      if (item.state === "weak") {
        return `<span class="topic-pill weak">🔴 ${esc(shortTitle)} (${item.a.result.percentage}%)</span>`;
      }
      if (item.state === "passed") {
        return `<span class="topic-pill passed">🟢 ${esc(shortTitle)} (${item.a.result.percentage}%)</span>`;
      }
      return `<span class="topic-pill pending">⚪ ${esc(shortTitle)}</span>`;
    })
    .join("");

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
        ${
          weak.length
            ? `<div style="font-size:0.8rem;font-weight:700;color:#b91c1c;margin-bottom:6px;">Needs extra focus (marked in red):</div>`
            : `<div style="font-size:0.8rem;font-weight:700;color:#166534;margin-bottom:6px;">Great job! No weak topics so far.</div>`
        }
        <div class="topic-slice-list">${pillsHtml}</div>
      </div>
    </div>`;
}

async function loadStudentApplications() {
  try {
    const data = await apiFetch("/api/student/applications");
    const apps = data.applications || [];
    const scores = data.assessments || [];
    document.getElementById("stuKpiApplied").textContent = apps.length;
    if (scores.length) {
      const avg = Math.round(scores.reduce((acc, x) => acc + Number(x.percentage || 0), 0) / scores.length);
      document.getElementById("stuKpiAvgScore").textContent = `${avg}%`;
    }

    document.getElementById("stuAppsBody").innerHTML = apps.length
      ? apps.map((a) => `<tr><td>${esc(a.applied_at)}</td><td><strong>${esc(a.job_title)}</strong></td><td>${esc(a.company)}</td><td><span class="badge badge-info">${esc(a.status)}</span></td><td>${a.proof_url ? `<a target="_blank" href="${esc(a.proof_url)}">View Proof ↗</a>` : "—"}</td></tr>`).join("")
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
function openTopicAssessment(assessmentId) {
  const asm = studentAssessmentsCache.find((a) => a.id === assessmentId);
  if (!asm) return;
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
  document.getElementById("assessSubmitBtn").disabled = false;
  document.getElementById("assessBody").innerHTML = questions
    .map(
      (q, qi) => `
    <div class="mcq-block" id="mcq_${qi}">
      <div style="font-weight:700;margin-bottom:6px;">Q${qi + 1}. ${esc(q.q)}</div>
      ${q.options
        .map(
          (opt, oi) => `<label class="mcq-opt"><input type="radio" name="mcq_ans_${qi}" value="${oi}" style="width:auto;" /> ${esc(opt)}</label>`
        )
        .join("")}
    </div>`
    )
    .join("");
}

async function submitAssessment() {
  if (!activeAssessmentCtx) return;
  const ctx = activeAssessmentCtx;
  const qs = ctx.questions;
  const submitBtn = document.getElementById("assessSubmitBtn");
  if (submitBtn && submitBtn.disabled) return;
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = "Submitting...";
  }
  let score = 0;
  qs.forEach((q, qi) => {
    const picked = document.querySelector(`input[name="mcq_ans_${qi}"]:checked`);
    const block = document.getElementById(`mcq_${qi}`);
    if (picked && Number(picked.value) === q.answer) {
      score++;
      block.style.borderColor = "#22c55e";
    } else {
      block.style.borderColor = "#ef4444";
    }
  });
  const pct = Math.round((score / qs.length) * 100);
  const statusLabel = pct >= 60 ? "Passed" : "Needs Review";
  showAlert("assessScoreBanner", `You scored ${score} / ${qs.length} (${pct}%) — ${statusLabel}. Returning to Dashboard...`, pct < 60);
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = "Submitting...";
  }

  let saveErr = "";
  try {
    await apiFetch("/api/student/submit-assessment", {
      method: "POST",
      body: JSON.stringify({
        assessment_id: ctx.assessment_id,
        assessment_type: ctx.assessment_type,
        title: ctx.title,
        topic_or_company: ctx.topic_or_company,
        score,
        total: qs.length,
      }),
    });
  } catch (err) {
    saveErr = err?.message || "Could not save score to server.";
  }

  // Refresh lists so new score immediately reflects in Scores & Job Tests
  await Promise.allSettled([loadStudentAssessments(), loadStudentApplications()]);

  if (submitBtn) submitBtn.textContent = "Submit Assessment";
  closeAssessmentModal();
  const isJob = String(ctx.assessment_type || "").toLowerCase() === "job";
  switchPortalTab("student", isJob ? "jobtests" : "applications");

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


