// =========================================================
// 2. FACULTY PORTAL
// =========================================================
let _facCompletedTopicsCache = null;
let _facCompletedTopicsRange = "today";
let _facSelectedBatch = "";
let _facDashStatsCache = null;
let _facKnownBatches = [];
let _facFeedbackCache = [];

const NOTION_BATCH_PALETTES = [
  { bg: "#ecfdf5", border: "#a7f3d0", text: "#065f46", dot: "#10b981", activeBg: "#d1fae5", activeBorder: "#059669" },
  { bg: "#eff6ff", border: "#bfdbfe", text: "#1e40af", dot: "#3b82f6", activeBg: "#dbeafe", activeBorder: "#2563eb" },
  { bg: "#fdf2f8", border: "#fbcfe8", text: "#9d174d", dot: "#ec4899", activeBg: "#fce7f3", activeBorder: "#db2777" },
  { bg: "#f5f3ff", border: "#ddd6fe", text: "#5b21b6", dot: "#8b5cf6", activeBg: "#ede9fe", activeBorder: "#7c3aed" },
  { bg: "#fff7ed", border: "#fed7aa", text: "#9a3412", dot: "#f97316", activeBg: "#ffedd5", activeBorder: "#ea580c" },
  { bg: "#f0fdfa", border: "#99f6e4", text: "#115e59", dot: "#14b8a6", activeBg: "#ccfbf1", activeBorder: "#0d9488" },
  { bg: "#fefce8", border: "#fef08a", text: "#854d0e", dot: "#eab308", activeBg: "#fef9c3", activeBorder: "#ca8a04" },
  { bg: "#fef2f2", border: "#fecaca", text: "#991b1b", dot: "#ef4444", activeBg: "#fee2e2", activeBorder: "#dc2626" },
];

async function initFacultyPortal() {
  const user = getUser() || {};
  const firstName = String(user.name || "Trainer").trim().split(/\s+/)[0];
  document.getElementById("facSidebarUser").textContent = user.name || user.email || "Faculty";
  const greetEl = document.getElementById("facMobGreeting");
  if (greetEl) greetEl.textContent = `Hi, ${firstName} 👋`;
  document.getElementById("facAttDate").value = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
  await Promise.all([
    loadGeofenceStatus("faculty", true),
    loadFacultyCompletedTopics(),
    loadHotTopics("fac", true),
    loadFacultyDashboard(),
    loadFacultyTopics(),
    typeof loadFacultyCurriculum === "function" ? loadFacultyCurriculum() : Promise.resolve(),
    typeof loadFacultyCustomAssessments === "function" ? loadFacultyCustomAssessments() : Promise.resolve(),
  ]);
}

async function refreshFacultyOverview() {
  await Promise.all([loadFacultyDashboard(), loadFacultyCompletedTopics()]);
}

function renderFacultyBatchBlocks() {
  const host = document.getElementById("facBatchBlocks");
  if (!host) return;
  const names = [...new Set([
    ...(facultyBatchesCache || []).map((b) => b.name).filter(Boolean),
    ...(_facKnownBatches || []).filter(Boolean),
  ])];
  if (!names.length) {
    host.innerHTML = "";
    return;
  }
  const allActive = !_facSelectedBatch;
  const allBtn = `<button type="button" class="notion-batch-block${allActive ? " active" : ""}" style="--nb-bg:#f8fafc;--nb-border:#cbd5e1;--nb-text:#0f172a;--nb-dot:#0f766e;--nb-active-bg:#e2f2f0;--nb-active-border:#0d9488;" onclick="selectFacultyBatchBlock('')">
    <span class="nb-dot"></span><span class="nb-name">All Batches</span><span class="nb-count">${names.length}</span>
  </button>`;
  const blocks = names.map((name, i) => {
    const pal = NOTION_BATCH_PALETTES[i % NOTION_BATCH_PALETTES.length];
    const active = _facSelectedBatch && _facSelectedBatch.toLowerCase() === name.toLowerCase();
    const bObj = (facultyBatchesCache || []).find((x) => String(x.name || "").toLowerCase() === name.toLowerCase());
    const stuCnt = bObj ? Number(bObj.student_count || 0) : "";
    return `<button type="button" class="notion-batch-block${active ? " active" : ""}" style="--nb-bg:${pal.bg};--nb-border:${pal.border};--nb-text:${pal.text};--nb-dot:${pal.dot};--nb-active-bg:${pal.activeBg};--nb-active-border:${pal.activeBorder};" onclick="selectFacultyBatchBlock('${escJs(name)}')">
      <span class="nb-dot"></span><span class="nb-name">${esc(name)}</span>${stuCnt !== "" ? `<span class="nb-count">${stuCnt}</span>` : ""}
    </button>`;
  }).join("");
  host.innerHTML = allBtn + blocks;
}

function updateFacultyKpisForBatch() {
  const s = _facDashStatsCache || {};
  const scopeBadge = document.getElementById("facKpiScopeBadge");
  if (_facSelectedBatch) {
    const match = (facultyBatchesCache || []).find((b) => String(b.name || "").trim().toLowerCase() === _facSelectedBatch.toLowerCase());
    document.getElementById("facKpiBatches").textContent = match ? "1" : "0";
    document.getElementById("facKpiStudents").textContent = match ? Number(match.student_count || 0) : 0;
    document.getElementById("facKpiTopics").textContent = match ? `${Number(match.topics_covered || 0)} / ${Number(match.topics_total || 0)}` : "0 / 0";
    document.getElementById("facKpiAssessments").textContent = match ? Number(match.assessments_count || 0) : 0;
    if (scopeBadge) {
      scopeBadge.textContent = `Showing: ${_facSelectedBatch}`;
      scopeBadge.className = "badge badge-info";
    }
  } else {
    document.getElementById("facKpiBatches").textContent = s.batches || 0;
    document.getElementById("facKpiStudents").textContent = s.students || 0;
    document.getElementById("facKpiTopics").textContent = `${s.topics_covered || 0} / ${s.topics_total || 0}`;
    document.getElementById("facKpiAssessments").textContent = s.assessments || 0;
    if (scopeBadge) {
      scopeBadge.textContent = "Showing: All Batches";
      scopeBadge.className = "badge badge-neutral";
    }
  }
}

async function selectFacultyBatchBlock(batchName) {
  _facSelectedBatch = batchName || "";
  renderFacultyBatchBlocks();
  updateFacultyKpisForBatch();
  await loadFacultyCompletedTopics();
}

function setFacultyCompletedRange(range) {
  _facCompletedTopicsRange = range || "today";
  renderCompletedTopicsWidget(
    document.getElementById("facCompletedTopicsBody"),
    _facCompletedTopicsCache,
    _facCompletedTopicsRange,
    "setFacultyCompletedRange",
    true
  );
}

async function loadFacultyCompletedTopics() {
  const bodyEl = document.getElementById("facCompletedTopicsBody");
  const badgeEl = document.getElementById("facCompTopicsBadge");
  if (!bodyEl) return;
  try {
    const qs = _facSelectedBatch ? `?batch=${encodeURIComponent(_facSelectedBatch)}` : "";
    const data = await apiFetch(`/api/faculty/completed-topics${qs}`);
    _facCompletedTopicsCache = data;
    if (Array.isArray(data.batches) && data.batches.length) {
      _facKnownBatches = data.batches;
    }
    renderFacultyBatchBlocks();
    const c = data.counts || {};
    if (badgeEl) {
      badgeEl.textContent = `Today: ${c.today || 0}`;
      badgeEl.className = `badge ${(c.today || 0) > 0 ? "badge-success" : "badge-info"}`;
    }
    renderCompletedTopicsWidget(bodyEl, data, _facCompletedTopicsRange, "setFacultyCompletedRange", true);
  } catch (err) {
    bodyEl.innerHTML = `<p style="color:var(--muted);margin:0;font-size:0.84rem;">${esc(err.message)}</p>`;
  }
}

async function loadFacultyDashboard() {
  try {
    const data = await apiFetch("/api/faculty/dashboard");
    facultyBatchesCache = data.batches || [];
    _facDashStatsCache = data.stats || {};
    renderFacultyBatchBlocks();
    updateFacultyKpisForBatch();
    // Populate Custom Assessment batch filter if present
    const caBatchFilter = document.getElementById("facCustomAsmBatchFilter");
    if (caBatchFilter) {
      const prev = caBatchFilter.value;
      caBatchFilter.innerHTML = `<option value="">All Batches</option>` + facultyBatchesCache.map((b) => `<option value="${esc(b.name)}">${esc(b.name)}</option>`).join("");
      if (facultyBatchesCache.some((b) => b.name === prev)) caBatchFilter.value = prev;
    }

    const batchOpts = `<option value="">-- Select Batch --</option>` + facultyBatchesCache.map((b) => `<option value="${esc(b.name)}" data-donor="${esc(b.donor)}">${esc(b.name)} (${esc(b.donor)})</option>`).join("");
    document.getElementById("facAttBatch").innerHTML = batchOpts;
    document.getElementById("facTopicBatch").innerHTML = batchOpts;
    const facDonors = [...new Set([...facultyBatchesCache.map((b) => b.donor).filter(Boolean), ...(portalConfig.projects || [])])];
    const donorSel = document.getElementById("facTopicDonor");
    if (donorSel) {
      donorSel.innerHTML = facDonors.map((p) => `<option value="${esc(p)}">${esc(p)}</option>`).join("");
      const defaultDonor = facultyBatchesCache.find((b) => b.donor)?.donor || "";
      if (defaultDonor) donorSel.value = defaultDonor;
    }

    document.getElementById("facBatchesList").innerHTML = facultyBatchesCache.length
      ? facultyBatchesCache.map((b) => `<span class="badge badge-info" style="margin:4px;font-size:0.82rem;padding:6px 12px;white-space:normal;word-break:break-word;max-width:100%;line-height:1.3;">${esc(b.name)} · ${esc(b.donor)} (${b.student_count || 0} students)</span>`).join("")
      : `<p style="color:var(--muted);">No batches assigned yet. Ask Admin to assign batches.</p>`;
  } catch (err) {
    document.getElementById("facBatchesList").innerHTML = `<p style="color:var(--muted);">${esc(err.message)}</p>`;
  }
}

async function loadAttendanceRoster() {
  const batch = document.getElementById("facAttBatch").value;
  const dateVal = document.getElementById("facAttDate").value || new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
  const selectAll = document.getElementById("facAttSelectAll");
  const summaryEl = document.getElementById("facAttGeoSummary");
  if (selectAll) selectAll.checked = false;
  if (!batch) {
    document.getElementById("facAttBody").innerHTML = `<tr><td colspan="5">Select a batch to load students.</td></tr>`;
    document.getElementById("facAttCountBadge").textContent = "Present: 0 / 0";
    if (summaryEl) summaryEl.className = "alert alert-info";
    loadFacultyClassPhotos("", dateVal);
    stopFacultyLivePin();
    return;
  }
  refreshFacultyLivePin(batch);
  loadFacultyClassPhotos(batch, dateVal);
  try {
    const data = await apiFetch(`/api/faculty/attendance?batch=${encodeURIComponent(batch)}&date=${encodeURIComponent(dateVal)}`);
    const students = data.students || [];
    const fg = data.faculty_geo;
    const cfg = data.geofence;
    if (summaryEl) {
      const cfgTxt = cfg && cfg.geo_enabled
        ? `Geofence: ${esc(cfg.location_label || "Pinned")} (${cfg.radius_m}m) · In: ${esc(cfg.class_start_time)} (+${cfg.window_min}m) · Out: ends ${esc(cfg.class_end_time)}`
        : "Geofence: Not enabled for this batch yet";
      const facTxt = fg
        ? `Your GPS Status (${esc(dateVal)}): ${fg.status} ${fg.check_in_at ? `· In ${fg.check_in_at.slice(11,16)}` : ""} ${fg.check_out_at ? `· Out ${fg.check_out_at.slice(11,16)}` : ""}`
        : `Your GPS Status (${esc(dateVal)}): Not checked in yet`;
      summaryEl.innerHTML = `${cfgTxt}<br/><strong>${esc(facTxt)}</strong>`;
      summaryEl.className = "alert alert-info show";
    }
    document.getElementById("facAttBody").innerHTML = students.length
      ? students
          .map((s) => {
            const g = s.geo;
            const st = g?.status || "Absent";
            const isChecked = st === "Present";
            const badgeCls = st === "Present" ? "badge-success" : st === "Half Day" ? "badge-info" : "badge-warn";
            const inTxt = g?.check_in_at ? `${esc(g.check_in_at.slice(11, 16))} IST${g.check_in_dist_m !== null ? ` (${g.check_in_dist_m}m)` : ""}` : "—";
            const outTxt = g?.check_out_at ? `${esc(g.check_out_at.slice(11, 16))} IST${g.check_out_dist_m !== null ? ` (${g.check_out_dist_m}m)` : ""}` : "—";
            const srcBadge = g?.source ? `<span class="badge badge-neutral" style="margin-left:4px;">${esc(g.source)}</span>` : "";
            const devHtml = s.device_bound
              ? ` <button type="button" class="btn btn-outline btn-sm" style="padding:2px 6px;font-size:0.7rem;margin-left:4px;" title="Reset bound phone (${esc(s.device_label || "device")})" onclick="resetStudentDevice('${escJs(s.email)}','${escJs(batch)}','faculty')">🔄 Reset Device</button>`
              : "";
            return `
        <tr data-att-email="${esc(s.email)}" data-att-name="${esc(s.name)}" data-orig-status="${esc(st)}" data-touched="0">
          <td><input type="checkbox" class="att-check" ${isChecked ? "checked" : ""} style="width:auto;transform:scale(1.2);cursor:pointer;" onchange="updateAttendanceRow(this)" /></td>
          <td><strong>${esc(s.name)}</strong><div style="font-size:0.75rem;color:var(--muted);">${esc(s.email)}${devHtml}</div></td>
          <td>${inTxt}</td>
          <td>${outTxt}</td>
          <td><span class="badge ${badgeCls} att-status-badge">${esc(st)}</span>${srcBadge}</td>
        </tr>`;
          })
          .join("")
      : `<tr><td colspan="5" style="color:var(--muted);">No students found in batch "${esc(batch)}".</td></tr>`;
    const blocked = data.blocked_attempts || [];
    if (blocked.length && summaryEl) {
      summaryEl.innerHTML += `<div style="margin-top:8px;padding:8px 10px;border-radius:8px;background:#fef2f2;color:#b91c1c;border:1px solid #fecaca;font-size:0.8rem;"><strong>⚠️ ${blocked.length} Blocked Proxy Attempt(s):</strong> ${blocked.slice(0, 4).map((b) => `${esc(b.user_email)} (${esc(b.reason)})`).join(" · ")}</div>`;
    }
    updateAttendanceSummary();
  } catch (err) {
    showAlert("facAttFeedback", err.message, true);
  }
}

function updateAttendanceRow(cb) {
  const tr = cb.closest("tr");
  if (tr) tr.setAttribute("data-touched", "1");
  const badge = tr?.querySelector(".att-status-badge");
  if (badge) {
    badge.textContent = cb.checked ? "Present" : "Absent";
    badge.className = `badge ${cb.checked ? "badge-success" : "badge-warn"} att-status-badge`;
  }
  updateAttendanceSummary();
}

function updateAttendanceSummary() {
  const checks = [...document.querySelectorAll(".att-check")];
  const present = checks.filter((c) => c.checked).length;
  document.getElementById("facAttCountBadge").textContent = `Present: ${present} / ${checks.length}`;
  const selectAll = document.getElementById("facAttSelectAll");
  if (selectAll) selectAll.checked = checks.length > 0 && present === checks.length;
  const touchedCount = document.querySelectorAll('#facAttBody tr[data-touched="1"]').length;
  const saveBtn = document.getElementById("facSaveAttBtn");
  if (saveBtn && !_facAttSaving) {
    saveBtn.textContent = touchedCount > 0 ? `💾 Save Attendance (${touchedCount} changed)` : "💾 Save Attendance";
  }
}

function toggleAllAttendance(checked) {
  document.querySelectorAll(".att-check").forEach((cb) => {
    cb.checked = checked;
    const tr = cb.closest("tr");
    if (tr) tr.setAttribute("data-touched", "1");
    const badge = tr?.querySelector(".att-status-badge");
    if (badge) {
      badge.textContent = checked ? "Present" : "Absent";
      badge.className = `badge ${checked ? "badge-success" : "badge-warn"} att-status-badge`;
    }
  });
  updateAttendanceSummary();
}

let _facBatchGeoPhotoOk = false;
let _facAttSaving = false;
let _facPhotoLoadSeq = 0;

function syncFacSaveAttLock() {
  const btn = document.getElementById("facSaveAttBtn");
  if (!btn) return;
  const isAdmin = getRole() === "admin";
  const locked = _facAttSaving || (!isAdmin && !_facBatchGeoPhotoOk);
  btn.disabled = locked;
  btn.title = !isAdmin && !_facBatchGeoPhotoOk ? "Upload a geotagged classroom photo first to unlock attendance saving" : "";
}

async function saveAttendance() {
  if (_facAttSaving) return;
  const sel = document.getElementById("facAttBatch");
  const batch = sel.value;
  const donor = sel.selectedOptions[0]?.getAttribute("data-donor") || "";
  const date = document.getElementById("facAttDate").value;
  const allRows = [...document.querySelectorAll("#facAttBody tr[data-att-email]")];
  const modifiedRows = allRows.filter((tr) => tr.getAttribute("data-touched") === "1");
  if (!batch || !allRows.length) return showAlert("facAttFeedback", "Select a batch with students first.", true);
  if (getRole() !== "admin" && !_facBatchGeoPhotoOk) {
    document.getElementById("facClassPhotoCard")?.scrollIntoView({ behavior: "smooth", block: "center" });
    return showAlert("facAttFeedback", "Hard Block: Upload at least 1 geotagged classroom photo (with GPS) for this batch and date before saving attendance.", true);
  }
  if (!modifiedRows.length) {
    return showAlert("facAttFeedback", "No attendance checkboxes were changed — existing GPS statuses (including Half Day) are untouched.");
  }
  const records = modifiedRows.map((tr) => ({
    email: tr.getAttribute("data-att-email"),
    name: tr.getAttribute("data-att-name"),
    status: tr.querySelector(".att-check")?.checked ? "Present" : "Absent",
  }));
  _facAttSaving = true;
  const saveBtn = document.getElementById("facSaveAttBtn");
  if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = "Saving..."; }
  try {
    const data = await apiFetch("/api/faculty/attendance", {
      method: "POST",
      body: JSON.stringify({ batch, donor, date, records }),
    });
    showAlert("facAttFeedback", data.message || "Attendance override saved!");
    await loadAttendanceRoster();
  } catch (err) {
    showAlert("facAttFeedback", err.message, true);
  } finally {
    _facAttSaving = false;
    syncFacSaveAttLock();
    updateAttendanceSummary();
  }
}

function syncFacTopicBatchDonor() {
  const bSel = document.getElementById("facTopicBatch");
  const dSel = document.getElementById("facTopicDonor");
  const donor = bSel?.selectedOptions?.[0]?.getAttribute("data-donor") || "";
  if (dSel && donor) dSel.value = donor;
}

function openFacAddTopicModal() {
  const modal = document.getElementById("facAddTopicModal");
  if (!modal) return;
  const donorSel = document.getElementById("facTopicDonor");
  const defaultDonor = facultyBatchesCache.find((b) => b.donor)?.donor || "";
  if (donorSel && defaultDonor) donorSel.value = defaultDonor;
  modal.classList.remove("hidden");
}

function closeFacAddTopicModal() {
  document.getElementById("facAddTopicModal")?.classList.add("hidden");
}

async function loadFacultyTopics() {
  try {
    const data = await apiFetch("/api/faculty/topics");
    const topics = data.topics || [];
    document.getElementById("facManualTopicsCard")?.classList.toggle("hidden", topics.length === 0);
    document.getElementById("facTopicsBody").innerHTML = topics.length
      ? topics
          .map((t) => {
            const note = t.class_note || null;
            const notePayload = JSON.stringify({
              note_id: note?.id || "",
              topic_ref_id: t.id || "",
              source_type: "custom",
              batch_name: t.batch || "",
              donor: t.donor || "",
              course_name: t.subject || "",
              topic_title: t.topic || "",
              att_date: (t.covered_at && /^\d{4}-\d{2}-\d{2}/.test(t.covered_at)) ? t.covered_at.slice(0, 10) : getIstDateStr(),
            });
            const noteBtns = note
              ? `${note.file_url ? `<a class="btn btn-notes-link btn-sm" style="padding:4px 9px;font-size:0.74rem;white-space:nowrap;" target="_blank" rel="noopener" href="${esc(note.file_url)}">📄 Notes PDF</a>` : `<button type="button" class="btn btn-notes-link btn-sm" style="padding:4px 9px;font-size:0.74rem;white-space:nowrap;" onclick="openClassNotesPreview('${escJs(note.id)}')">📄 Notes</button>`}
                 <button type="button" class="btn btn-outline btn-sm" style="padding:4px 8px;font-size:0.74rem;" title="Update class speech notes" onclick='openClassNotesModal(${esc(notePayload)})'>↻</button>`
              : `<button type="button" class="btn btn-outline btn-sm" style="padding:4px 9px;font-size:0.74rem;white-space:nowrap;" onclick='openClassNotesModal(${esc(notePayload)})'>🎙️ Speech Notes</button>`;
            return `
        <tr>
          <td><strong>${esc(t.subject)}</strong></td>
          <td>${esc(t.topic)}</td>
          <td>${esc(t.donor)} ${t.batch ? `· ${esc(t.batch)}` : ""}</td>
          <td><span class="badge ${t.status === "Covered" ? "badge-success" : "badge-warn"}">${esc(t.status)}</span></td>
          <td>
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              ${noteBtns}
              ${
                t.status === "Covered"
                  ? `<span style="font-size:0.76rem;color:var(--muted);">Sent (${esc(t.covered_at)})</span>`
                  : `<button type="button" class="btn btn-primary btn-sm" onclick="markTopicCovered('${esc(t.id)}', this)">✓ Mark Covered &amp; Send Test</button>`
              }
            </div>
          </td>
        </tr>`;
          })
          .join("")
      : `<tr><td colspan="5" style="color:var(--muted);">No extra custom topics added yet — your full curriculum is displayed in the <strong>Curriculum Progress</strong> tree above.</td></tr>`;
  } catch (err) {
    document.getElementById("facTopicsBody").innerHTML = `<tr><td colspan="5">${esc(err.message)}</td></tr>`;
  }
}

document.getElementById("facAddTopicForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const submitBtn = e.target.querySelector('button[type="submit"]');
  if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = "Adding..."; }
  try {
    const user = getUser() || {};
    const data = await apiFetch("/api/faculty/topics", {
      method: "POST",
      body: JSON.stringify({
        subject: document.getElementById("facTopicSubject").value.trim(),
        topic: document.getElementById("facTopicName").value.trim(),
        donor: document.getElementById("facTopicDonor").value,
        batch: document.getElementById("facTopicBatch").value,
        faculty_name: user.name || "Faculty",
      }),
    });
    showAlert("facTopicFeedback", data.message);
    document.getElementById("facTopicName").value = "";
    closeFacAddTopicModal();
    loadFacultyTopics();
  } catch (err) {
    showAlert("facTopicFeedback", err.message, true);
  } finally {
    if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = "Add Topic"; }
  }
});

async function markTopicCovered(topicId, btn) {
  if (!confirm("Mark this topic as Covered? System will pick 18 MCQs from the Central Repository and email all students in the batch.")) return;
  btn.disabled = true;
  btn.textContent = "Generating & Emailing...";
  try {
    const data = await apiFetch("/api/faculty/mark-covered", {
      method: "POST",
      body: JSON.stringify({ topic_id: topicId, question_count: 18 }),
    });
    showAlert("facTopicFeedback", data.message);
    loadFacultyTopics();
    loadFacultyDashboard();
    loadFacultyCompletedTopics();
  } catch (err) {
    showAlert("facTopicFeedback", err.message, true);
    btn.disabled = false;
    btn.textContent = "✓ Mark Covered & Send Test";
  }
}

function switchFacResultsTab(sub) {
  document.querySelectorAll("[data-fac-res-tab]").forEach((btn) => {
    btn.classList.toggle("active", btn.getAttribute("data-fac-res-tab") === sub);
  });
  document.getElementById("facResWeakView")?.classList.toggle("hidden", sub !== "weak");
  document.getElementById("facResStudentsView")?.classList.toggle("hidden", sub !== "students");
  document.getElementById("facResultsContainer")?.classList.toggle("hidden", sub !== "assessments");
}

let _facResultsCache = [];

async function loadFacultyResults() {
  const weakEl = document.getElementById("facResWeakView");
  try {
    const data = await apiFetch("/api/faculty/results");
    _facResultsCache = data.assessments || [];
    const batchSel = document.getElementById("facResBatchFilter");
    if (batchSel) {
      const prev = batchSel.value;
      const batches = [...new Set(_facResultsCache.map((a) => a.batch).filter(Boolean))].sort();
      batchSel.innerHTML = `<option value="">All Batches</option>` + batches.map((b) => `<option value="${esc(b)}">${esc(b)}</option>`).join("");
      if (batches.includes(prev)) batchSel.value = prev;
    }
    renderFacultyResultsFiltered();
  } catch (err) {
    if (weakEl) weakEl.innerHTML = `<p style="color:var(--muted);">${esc(err.message)}</p>`;
  }
}

function renderFacultyPerfPie() {
  const host = document.getElementById("facPerfPieBody");
  if (!host) return;
  const selBatch = (document.getElementById("facResBatchFilter")?.value || "").trim().toLowerCase();
  const selTopic = (document.getElementById("facPerfTopicFilter")?.value || "").trim();
  let list = selBatch
    ? _facResultsCache.filter((a) => String(a.batch || "").trim().toLowerCase() === selBatch)
    : _facResultsCache;
  if (selTopic) {
    list = list.filter((a) => String(a.id || a.title || "") === selTopic);
  }

  const subs = [];
  for (const a of list) {
    for (const s of a.submissions || []) {
      subs.push({
        name: s.name || s.email || "Student",
        email: s.email || "",
        pct: Math.round(Number(s.percentage || 0)),
        test: a.topic || a.title || "Test",
      });
    }
  }

  const bands = [
    { key: "vgood", label: "Very Good", range: "≥ 80%", color: "#10b981", items: subs.filter((s) => s.pct >= 80) },
    { key: "good", label: "Good", range: "65–79%", color: "#3b82f6", items: subs.filter((s) => s.pct >= 65 && s.pct < 80) },
    { key: "avg", label: "Avg", range: "50–64%", color: "#f59e0b", items: subs.filter((s) => s.pct >= 50 && s.pct < 65) },
    { key: "bavg", label: "Below Avg", range: "< 50%", color: "#ef4444", items: subs.filter((s) => s.pct < 50) },
  ];
  const avgPct = subs.length ? Math.round(subs.reduce((acc, s) => acc + s.pct, 0) / subs.length) : null;
  const pieHtml = buildDonutPieHtml(
    bands.map((b) => ({ label: b.label, value: b.items.length, color: b.color })),
    avgPct !== null ? `${avgPct}%` : "—",
    subs.length ? `${subs.length} Sub${subs.length === 1 ? "" : "s"}` : "0 Subs",
    164,
    26
  );

  const tierCards = bands
    .map((b) => {
      const share = subs.length ? Math.round((b.items.length / subs.length) * 100) : 0;
      const listHtml = b.items.length
        ? b.items
            .slice()
            .sort((x, y) => x.pct - y.pct)
            .slice(0, 30)
            .map((s) => `<div><strong>${esc(s.name)}</strong> — ${s.pct}%${!selTopic ? ` <span style="color:var(--muted);">(${esc(s.test)})</span>` : ""}</div>`)
            .join("") + (b.items.length > 30 ? `<div style="color:var(--muted);">+ ${b.items.length - 30} more…</div>` : "")
        : `<div style="color:var(--muted);">${subs.length ? "None in this tier." : "Waiting for student submissions."}</div>`;
      return `
        <details class="perf-tier-box">
          <summary class="perf-tier-summary">
            <span style="display:inline-flex;align-items:center;gap:6px;"><span class="legend-dot" style="background:${b.color};"></span>${esc(b.label)} <span style="color:var(--muted);font-weight:500;font-size:0.72rem;">${esc(b.range)}</span></span>
            <span>${b.items.length} <span style="color:var(--muted);font-weight:600;">(${share}%)</span></span>
          </summary>
          <div class="perf-tier-names">${listHtml}</div>
        </details>`;
    })
    .join("");

  const helperTxt = subs.length
    ? "Click any tier below to expand student names &amp; scores:"
    : "No student submissions yet for this batch / test — chart slices fill automatically as students complete tests.";

  host.innerHTML = `
    <div class="topic-pie-layout" style="align-items:center;">
      ${pieHtml}
      <div class="topic-pie-details">
        <div style="font-size:0.78rem;color:var(--muted);margin-bottom:6px;">${helperTxt}</div>
        <div class="perf-tier-grid">${tierCards}</div>
      </div>
    </div>`;
}

function renderFacultyResultsFiltered() {
  const weakEl = document.getElementById("facResWeakView");
  const stuEl = document.getElementById("facResStudentsView");
  const asmEl = document.getElementById("facResultsContainer");
  try {
    const selBatch = (document.getElementById("facResBatchFilter")?.value || "").trim().toLowerCase();
    const selStatus = (document.getElementById("facResStatusFilter")?.value || "").trim();
    const selSort = (document.getElementById("facResSortFilter")?.value || "weak_first").trim();
    const searchQ = (document.getElementById("facResSearchInput")?.value || "").trim().toLowerCase();
    let list = selBatch
      ? _facResultsCache.filter((a) => String(a.batch || "").trim().toLowerCase() === selBatch)
      : _facResultsCache;
    if (searchQ) {
      list = list.filter((a) => {
        const metaMatch = `${a.title || ""} ${a.topic || ""} ${a.subject || ""} ${a.batch || ""}`.toLowerCase().includes(searchQ);
        const stuMatch = (a.submissions || []).some((s) => `${s.name || ""} ${s.email || ""}`.toLowerCase().includes(searchQ));
        return metaMatch || stuMatch;
      });
    }

    // Populate Topic/Test selector for Batch Performance Pie Chart
    const topicSel = document.getElementById("facPerfTopicFilter");
    if (topicSel) {
      const prevTopic = topicSel.value;
      const opts = list.map((a) => {
        const subCnt = Array.isArray(a.submissions) ? a.submissions.length : 0;
        const val = String(a.id || a.title || "");
        const label = `${a.title || a.topic || "Test"}${!selBatch && a.batch ? ` (${a.batch})` : ""} · ${subCnt} sub${subCnt === 1 ? "" : "s"}`;
        return `<option value="${esc(val)}">${esc(label)}</option>`;
      });
      topicSel.innerHTML = `<option value="">All Topics / Tests (${list.length})</option>${opts.join("")}`;
      if (prevTopic && [...topicSel.options].some((o) => o.value === prevTopic)) topicSel.value = prevTopic;
    }
    renderFacultyPerfPie();

    // 1. Consolidated Weak Topics View (across ALL students' topic assessments)
    let topicStats = list
      .map((a) => {
        const subs = Array.isArray(a.submissions) ? a.submissions : [];
        const weakSubs = subs.filter((s) => Number(s.percentage || 0) < 60);
        const passSubs = subs.filter((s) => Number(s.percentage || 0) >= 60);
        const avg = subs.length
          ? Math.round(subs.reduce((acc, s) => acc + Number(s.percentage || 0), 0) / subs.length)
          : null;
        return { ...a, totalSubs: subs.length, weakSubs, passSubs, avg };
      });
    if (selStatus === "weak") {
      topicStats = topicStats.filter((t) => t.weakSubs.length > 0 || (t.avg !== null && t.avg < 60));
    } else if (selStatus === "strong") {
      topicStats = topicStats.filter((t) => t.totalSubs > 0 && t.weakSubs.length === 0 && (t.avg === null || t.avg >= 60));
    }
    topicStats.sort((a, b) => {
      if (selSort === "avg_desc") return (b.avg === null ? -1 : b.avg) - (a.avg === null ? -1 : a.avg);
      if (selSort === "subs_desc") return b.totalSubs - a.totalSubs;
      if (selSort === "name_asc") return String(a.title || "").localeCompare(String(b.title || ""));
      if (b.weakSubs.length !== a.weakSubs.length) return b.weakSubs.length - a.weakSubs.length;
      const aAvg = a.avg === null ? 999 : a.avg;
      const bAvg = b.avg === null ? 999 : b.avg;
      return aAvg - bAvg;
    });

    if (weakEl) {
      weakEl.innerHTML = topicStats.length
        ? topicStats
            .map((t) => {
              const weakPct = t.totalSubs ? Math.round((t.weakSubs.length / t.totalSubs) * 100) : 0;
              const passPct = t.totalSubs ? 100 - weakPct : 0;
              const needsSession = t.weakSubs.length > 0;
              const weakNames = t.weakSubs.map((s) => `${esc(s.name)} (${s.percentage}%)`).join(", ");
              return `
                <div class="weak-topic-card ${needsSession ? "needs-session" : ""}">
                  <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;flex-wrap:wrap;">
                    <div>
                      <strong>${esc(t.title)}</strong>
                      <div style="font-size:0.78rem;color:var(--muted);">${esc(t.subject || "")} · ${esc(t.donor || "")} ${t.batch ? `· ${esc(t.batch)}` : ""}</div>
                    </div>
                    <div style="display:flex;gap:6px;flex-wrap:wrap;">
                      ${needsSession ? `<span class="badge badge-danger">Extra Session Suggested</span>` : t.totalSubs ? `<span class="badge badge-success">Strong Topic</span>` : `<span class="badge badge-neutral">No Submissions</span>`}
                      <span class="badge ${t.avg !== null && t.avg < 60 ? "badge-danger" : "badge-info"}">${t.avg !== null ? `Avg ${t.avg}%` : "Avg —"}</span>
                    </div>
                  </div>
                  <div class="weak-bar-track">
                    <div class="weak-bar-fill-red" style="width:${weakPct}%"></div>
                    <div class="weak-bar-fill-green" style="width:${passPct}%"></div>
                  </div>
                  <div style="display:flex;justify-content:space-between;gap:8px;font-size:0.8rem;flex-wrap:wrap;">
                    <span><strong style="color:#b91c1c;">${t.weakSubs.length} weak</strong> · <strong style="color:#166534;">${t.passSubs.length} passed</strong> (${t.totalSubs}/${t.expected_students || t.totalSubs} attended)</span>
                  </div>
                  ${needsSession ? `<div style="margin-top:6px;font-size:0.78rem;color:#7f1d1d;"><strong>Weak students:</strong> ${weakNames}</div>` : ""}
                </div>`;
            })
            .join("")
        : `<p style="color:var(--muted);margin:0;">No topic assessments sent yet.</p>`;
    }

    // 2. Student-Wise Topic Breakdown View
    const stuMap = new Map();
    for (const a of list) {
      for (const s of a.submissions || []) {
        const key = String(s.email || "").toLowerCase();
        if (!key) continue;
        if (!stuMap.has(key)) {
          stuMap.set(key, { name: s.name || key, email: s.email, passed: [], weak: [], totalPct: 0, count: 0 });
        }
        const entry = stuMap.get(key);
        const pct = Number(s.percentage || 0);
        entry.totalPct += pct;
        entry.count++;
        if (pct < 60) entry.weak.push({ label: a.topic || a.title, pct });
        else entry.passed.push({ label: a.topic || a.title, pct });
      }
    }
    let stuList = [...stuMap.values()];
    if (searchQ) {
      const matchedByName = stuList.filter((st) => `${st.name} ${st.email}`.toLowerCase().includes(searchQ));
      if (matchedByName.length) stuList = matchedByName;
    }
    if (selStatus === "weak") stuList = stuList.filter((st) => st.weak.length > 0);
    else if (selStatus === "strong") stuList = stuList.filter((st) => st.weak.length === 0 && st.count > 0);
    stuList.sort((a, b) => {
      if (selSort === "avg_desc") return (b.totalPct / Math.max(1, b.count)) - (a.totalPct / Math.max(1, a.count));
      if (selSort === "subs_desc") return b.count - a.count;
      if (selSort === "name_asc") return String(a.name || "").localeCompare(String(b.name || ""));
      if (b.weak.length !== a.weak.length) return b.weak.length - a.weak.length;
      return a.totalPct / Math.max(1, a.count) - b.totalPct / Math.max(1, b.count);
    });
    if (stuEl) {
      stuEl.innerHTML = stuList.length
        ? stuList
            .map((st) => {
              const avg = Math.round(st.totalPct / Math.max(1, st.count));
              return `
                <div class="weak-topic-card ${st.weak.length ? "needs-session" : ""}">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
                    <div>
                      <strong>${esc(st.name)}</strong>
                      <div style="font-size:0.76rem;color:var(--muted);">${esc(st.email)}</div>
                    </div>
                    <div style="display:flex;gap:6px;flex-wrap:wrap;">
                      <span class="badge badge-danger">Weak: ${st.weak.length}</span>
                      <span class="badge badge-success">Passed: ${st.passed.length}</span>
                      <span class="badge badge-info">Avg: ${avg}%</span>
                    </div>
                  </div>
                  <div class="topic-slice-list">
                    ${st.weak.map((w) => `<span class="topic-pill weak">🔴 ${esc(w.label)} (${w.pct}%)</span>`).join("")}
                    ${st.passed.map((p) => `<span class="topic-pill passed">🟢 ${esc(p.label)} (${p.pct}%)</span>`).join("")}
                  </div>
                </div>`;
            })
            .join("")
        : `<p style="color:var(--muted);margin:0;">No student submissions yet.</p>`;
    }

    // 3. Existing By-Assessment Table
    asmEl.innerHTML = list.length
      ? list
          .map(
            (a) => `
        <div class="panel-card" style="margin-bottom:14px;">
          <div class="panel-header">
            <div>
              <strong>${esc(a.title)}</strong>
              <div style="font-size:0.8rem;color:var(--muted);">${esc(a.donor)} · ${esc(a.batch || "All")} · Created ${esc(a.created_at)}</div>
            </div>
            <span class="badge badge-info">Attended: ${a.attended_count} / ${a.expected_students || a.attended_count}</span>
          </div>
          ${
            a.submissions.length
              ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>Student</th><th>Email</th><th>Score</th><th>Percentage</th><th>Status</th><th>Submitted</th></tr></thead><tbody>
                ${a.submissions.map((s) => `<tr><td><strong>${esc(s.name)}</strong></td><td>${esc(s.email)}</td><td>${s.score}/${s.total}</td><td>${s.percentage}%</td><td><span class="badge ${s.percentage >= 60 ? "badge-success" : "badge-warn"}">${esc(s.status)}</span></td><td>${esc(s.submitted_at)}</td></tr>`).join("")}
              </tbody></table></div>`
              : `<p style="color:var(--muted);margin:0;">No student submissions yet.</p>`
          }
        </div>`
          )
          .join("")
      : `<p style="color:var(--muted);">No assessments sent yet.</p>`;
  } catch (err) {
    if (weakEl) weakEl.innerHTML = `<p style="color:var(--muted);">${esc(err.message)}</p>`;
  }
}

async function loadFacultyFeedback() {
  const el = document.getElementById("facFeedbackBody");
  if (!el) return;
  try {
    const data = await apiFetch("/api/faculty/feedback");
    _facFeedbackCache = data.by_batch || [];
    const sel = document.getElementById("facFbBatchFilter");
    if (sel) {
      const prev = sel.value;
      const names = _facFeedbackCache.map((b) => b.batch_name).filter(Boolean);
      sel.innerHTML = `<option value="">All Batches (${names.length})</option>` + names.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join("");
      if (names.includes(prev)) sel.value = prev;
    }
    renderFacultyFeedbackFiltered();
  } catch (err) {
    el.innerHTML = `<p style="color:var(--muted);">${esc(err.message)}</p>`;
  }
}

function renderFacultyFeedbackFiltered() {
  const el = document.getElementById("facFeedbackBody");
  if (!el) return;
  const selBatch = (document.getElementById("facFbBatchFilter")?.value || "").trim().toLowerCase();
  const byBatch = selBatch
    ? _facFeedbackCache.filter((b) => String(b.batch_name || "").trim().toLowerCase() === selBatch)
    : _facFeedbackCache;
  if (!byBatch.length) {
    el.innerHTML = `<p style="color:var(--muted);margin:0;">No anonymous student feedback submitted for ${selBatch ? "this batch" : "your batches"} yet.</p>`;
    return;
  }
  el.innerHTML = byBatch.map((b) => renderFeedbackSummaryHtml(b, `${b.batch_name} (${b.donor || "Batch"})`)).join("");
}

// =========================================================
// CSR DAILY BATCH PHOTO PROOF (Faculty Upload + Watermark)
// =========================================================
async function loadFacultyClassPhotos(batch, dateVal) {
  const badge = document.getElementById("facPhotoStatusBadge");
  const listEl = document.getElementById("facPhotoList");
  if (!badge || !listEl) return;
  const reqSeq = ++_photoSeqNext();
  if (!batch) {
    _facBatchGeoPhotoOk = false;
    syncFacSaveAttLock();
    badge.textContent = "Select a batch";
    badge.className = "badge badge-neutral";
    listEl.innerHTML = "";
    return;
  }
  try {
    const data = await apiFetch(`/api/faculty/class-photos?batch=${encodeURIComponent(batch)}&date=${encodeURIComponent(dateVal)}`);
    if (reqSeq !== _facPhotoLoadSeq) return; // stale response from earlier batch switch
    const photos = data.photos || [];
    _facBatchGeoPhotoOk = photos.some((p) => p.lat !== null && p.lat !== undefined && p.lng !== null && p.lng !== undefined);
    syncFacSaveAttLock();
    if (!photos.length) {
      badge.textContent = "🔒 Photo Required (Attendance Locked)";
      badge.className = "badge badge-warn";
      listEl.innerHTML = `<span style="font-size:0.8rem;color:#b45309;">Upload a <strong>geotagged photo (with GPS)</strong> for ${esc(dateVal)} to unlock attendance saving.</span>`;
      return;
    }
    if (!_facBatchGeoPhotoOk) {
      badge.textContent = "🔒 Geotagged Photo Required";
      badge.className = "badge badge-warn";
    } else {
      badge.textContent = `✓ Geotagged Proof (${photos.length}) · Unlocked`;
      badge.className = "badge badge-success";
    }
    const folderBtn = data.folder_url
      ? `<a href="${esc(data.folder_url)}" target="_blank" rel="noopener" class="btn btn-outline btn-sm" style="font-size:0.74rem;padding:4px 8px;">📁 Open Batch Folder</a>`
      : "";
    listEl.innerHTML =
      photos.map((p) => {
        const gpsTag = p.inside_geofence === 1 ? " · GPS ✓" : p.inside_geofence === 0 ? ` · GPS ${p.dist_m}m` : "";
        return `<a href="${esc(p.file_url)}" target="_blank" rel="noopener" class="badge badge-info" style="text-decoration:none;padding:6px 10px;font-size:0.76rem;">🖼️ ${esc(p.session_slot || "Photo")} (${esc((p.uploaded_at || "").slice(11, 16))}${esc(gpsTag)}) ↗</a>`;
      }).join("") + folderBtn;
  } catch (err) {
    if (reqSeq !== _facPhotoLoadSeq) return;
    badge.textContent = "Load failed";
    badge.className = "badge badge-warn";
    listEl.innerHTML = `<span style="font-size:0.78rem;color:var(--muted);">${esc(err.message)}</span>`;
  }
}

function _photoSeqNext() { return ++_facPhotoLoadSeq; }

function triggerClassPhotoUpload() {
  const batch = document.getElementById("facAttBatch")?.value || "";
  if (!batch) {
    showAlert("facPhotoFeedback", "Please select a batch first.", true);
    return;
  }
  clearAlert("facPhotoFeedback");
  const input = document.getElementById("facPhotoInput");
  if (input) { input.value = ""; input.click(); }
}

function getOptionalBrowserGps() {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve({ lat: null, lng: null });
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
      () => resolve({ lat: null, lng: null }),
      { enableHighAccuracy: true, timeout: 6000, maximumAge: 60000 }
    );
  });
}

function compressAndWatermarkPhoto(file, metaLines) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read selected image."));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("Invalid image file."));
      img.onload = () => {
        const maxW = 1400;
        const scale = img.width > maxW ? maxW / img.width : 1;
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, w, h);

        // CSR Audit Watermark Strip at bottom
        const fontSize = Math.max(14, Math.round(w * 0.018));
        const lineH = Math.round(fontSize * 1.4);
        const pad = Math.round(fontSize * 0.7);
        const barH = pad * 2 + lineH * metaLines.length;
        ctx.fillStyle = "rgba(15, 23, 42, 0.78)";
        ctx.fillRect(0, h - barH, w, barH);
        ctx.fillStyle = "#f8fafc";
        ctx.font = `600 ${fontSize}px system-ui, -apple-system, sans-serif`;
        metaLines.forEach((line, i) => {
          ctx.fillText(line, pad, h - barH + pad + fontSize + i * lineH, w - pad * 2);
        });

        const dataUrl = canvas.toDataURL("image/jpeg", 0.82);
        resolve(dataUrl.split(",")[1] || "");
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

async function handleClassPhotoSelected(input) {
  const file = input.files && input.files[0];
  if (!file) return;
  const sel = document.getElementById("facAttBatch");
  const batch = sel?.value || "";
  const donor = sel?.selectedOptions?.[0]?.getAttribute("data-donor") || "CSR";
  const dateVal = document.getElementById("facAttDate")?.value || new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
  const slot = document.getElementById("facPhotoSlot")?.value || "Full Day";
  const note = (document.getElementById("facPhotoNote")?.value || "").trim();
  const checks = [...document.querySelectorAll(".att-check")];
  const presentCount = checks.filter((c) => c.checked).length;
  const totalCount = checks.length;
  const user = getUser() || {};
  const btn = document.getElementById("facPhotoUploadBtn");

  if (btn) { btn.disabled = true; btn.textContent = "⏳ Uploading..."; }
  clearAlert("facPhotoFeedback");
  try {
    const gps = await getOptionalBrowserGps();
    if (gps.lat === null || gps.lng === null) {
      throw new Error("GPS location is required for CSR geotagged batch proof. Enable Location permission in your browser settings and try again.");
    }
    const istNow = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().replace("T", " ").slice(0, 16) + " IST";
    const gpsTxt = `GPS: ${gps.lat.toFixed(5)}, ${gps.lng.toFixed(5)}`;
    const lines = [
      `${donor}  |  ${batch}  |  ${slot}`,
      `${istNow}  |  Trainer: ${user.name || user.email || "Faculty"}  |  Present: ${presentCount}/${totalCount}`,
      note ? `${gpsTxt}  |  Note: ${note}` : gpsTxt,
    ];
    const base64 = await compressAndWatermarkPhoto(file, lines);
    const res = await apiFetch("/api/faculty/class-photos", {
      method: "POST",
      body: JSON.stringify({
        batch, donor, att_date: dateVal, session_slot: slot, note,
        mimeType: "image/jpeg", base64,
        lat: gps.lat, lng: gps.lng,
        present_count: presentCount, total_count: totalCount,
      }),
    });
    const noteEl = document.getElementById("facPhotoNote");
    if (noteEl) noteEl.value = "";
    const gpsMsg = res.inside_geofence === 1 ? " (GPS Verified ✓)" : res.inside_geofence === 0 ? ` (GPS ${res.dist_m}m from class)` : "";
    showAlert("facPhotoFeedback", `${res.message}${gpsMsg}`);
    await loadFacultyClassPhotos(batch, dateVal);
  } catch (err) {
    showAlert("facPhotoFeedback", err.message, true);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = "📷 Capture / Upload Photo"; }
  }
}

// =========================================================
// CLASS SPEECH -> TODAY'S CLASS NOTES PDF (Faculty)
// =========================================================
let _cnEditingNoteId = "";

function openClassNotesModal(preset = null) {
  const modal = document.getElementById("classNotesModal");
  if (!modal) return;
  _cnEditingNoteId = String(preset?.note_id || "").trim();
  const batchSel = document.getElementById("cnBatch");
  const batches = (Array.isArray(facultyBatchesCache) && facultyBatchesCache.length)
    ? facultyBatchesCache
    : [];
  if (batchSel) {
    batchSel.innerHTML = `<option value="">-- Select Batch --</option>` +
      batches.map((b) => `<option value="${esc(b.name)}" data-donor="${esc(b.donor || "")}">${esc(b.name)} (${esc(b.donor || "")})</option>`).join("");
    if (preset?.batch_name && !batches.some((b) => b.name === preset.batch_name)) {
      batchSel.innerHTML += `<option value="${esc(preset.batch_name)}" data-donor="${esc(preset.donor || "")}">${esc(preset.batch_name)}</option>`;
    }
    batchSel.value = preset?.batch_name || _facSelectedBatch || (batches[0]?.name || "");
  }
  document.getElementById("cnTopicRefId").value = preset?.topic_ref_id || "";
  document.getElementById("cnSourceType").value = preset?.source_type || (preset?.topic_ref_id ? "curriculum" : "notes_only");
  document.getElementById("cnDonor").value = preset?.donor || "";
  document.getElementById("cnDate").value = preset?.att_date || getIstDateStr();
  document.getElementById("cnCourse").value = preset?.course_name || "";
  document.getElementById("cnTopicTitle").value = preset?.topic_title || "";
  document.getElementById("cnTranscript").value = "";
  const fi = document.getElementById("cnFileInput");
  if (fi) fi.value = "";
  syncClassNotesBatchMeta();
  updateClassNotesStats();
  clearAlert("cnFeedback");
  const actEl = document.getElementById("cnResultActions");
  if (actEl) { actEl.innerHTML = ""; actEl.classList.add("hidden"); }
  modal.classList.remove("hidden");
  setTimeout(() => {
    if (preset?.topic_title) document.getElementById("cnTranscript")?.focus();
    else document.getElementById("cnTopicTitle")?.focus();
  }, 60);
}

function closeClassNotesModal() {
  document.getElementById("classNotesModal")?.classList.add("hidden");
}

function syncClassNotesBatchMeta() {
  const opt = document.getElementById("cnBatch")?.selectedOptions?.[0];
  const donor = opt?.getAttribute("data-donor") || "";
  if (donor) document.getElementById("cnDonor").value = donor;
}

function loadTranscriptFile(input) {
  const file = input?.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    let txt = String(reader.result || "").replace(/\r\n/g, "\n");
    // Strip VTT/SRT timestamps cleanly before displaying
    txt = txt.replace(/^WEBVTT[^\n]*\n+/i, "")
      .replace(/^\d+\s*$/gm, "")
      .replace(/^\d{1,2}:\d{2}:\d{2}[.,]\d{3}\s*-->\s*\d{1,2}:\d{2}:\d{2}[.,]\d{3}.*$/gm, "")
      .replace(/\n{3,}/g, "\n\n").trim();
    document.getElementById("cnTranscript").value = txt;
    if (!document.getElementById("cnTopicTitle").value.trim()) {
      document.getElementById("cnTopicTitle").value = file.name.replace(/\.(txt|md|srt|vtt)$/i, "").replace(/[_-]+/g, " ").trim();
    }
    updateClassNotesStats();
    showAlert("cnFeedback", `Loaded "${file.name}" (${txt.split(/\s+/).filter(Boolean).length} words). Click Generate when ready!`);
  };
  reader.onerror = () => showAlert("cnFeedback", "Could not read transcript file.", true);
  reader.readAsText(file);
}

function updateClassNotesStats() {
  const el = document.getElementById("cnWordStats");
  const txt = (document.getElementById("cnTranscript")?.value || "").trim();
  const words = txt ? txt.split(/\s+/).filter(Boolean).length : 0;
  const estTok = Math.round(words * 1.32);
  const estCost = ((estTok + 350) / 1e6) * 0.0225 + (Math.min(4000, Math.max(950, Math.round(words * 0.52 + 800))) / 1e6) * 0.09;
  if (el) {
    el.textContent = words
      ? `${words.toLocaleString()} words · ~${estTok.toLocaleString()} input tokens · Est. ~$${estCost.toFixed(5)} (DeepSeek V4.1 Flash)`
      : `0 words · ~0 tokens · Powered by DeepSeek V4.1 Flash (paid fallback key)`;
  }
}

document.getElementById("classNotesForm")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  clearAlert("cnFeedback");
  const actEl = document.getElementById("cnResultActions");
  if (actEl) { actEl.innerHTML = ""; actEl.classList.add("hidden"); }
  const btn = document.getElementById("cnSubmitBtn");
  const origTxt = btn?.textContent || "✨ Generate Today's Class Notes PDF";
  if (btn) { btn.disabled = true; btn.textContent = "⏳ Generating Notes PDF & Uploading..."; }
  try {
    const user = getUser() || {};
    const res = await apiFetch("/api/faculty/class-notes", {
      method: "POST",
      body: JSON.stringify({
        note_id: _cnEditingNoteId,
        topic_ref_id: document.getElementById("cnTopicRefId").value.trim(),
        source_type: document.getElementById("cnSourceType").value.trim() || "notes_only",
        batch_name: document.getElementById("cnBatch").value.trim(),
        donor: document.getElementById("cnDonor").value.trim(),
        course_name: document.getElementById("cnCourse").value.trim(),
        topic_title: document.getElementById("cnTopicTitle").value.trim(),
        att_date: document.getElementById("cnDate").value.trim(),
        transcript: document.getElementById("cnTranscript").value.trim(),
        faculty_name: user.name || "",
      }),
    });
    showAlert("cnFeedback", `${res.message} (via ${res.llm_model || res.llm_provider})`);
    if (actEl) {
      const btns = [];
      if (res.file_url) {
        btns.push(`<a href="${esc(res.file_url)}" target="_blank" rel="noopener" class="btn btn-primary btn-sm">↗ Open PDF in Google Drive</a>`);
      }
      if (res.id) {
        btns.push(`<button type="button" class="btn btn-outline btn-sm" onclick="openClassNotesPreview('${escJs(res.id)}')">👁 Preview Notes</button>`);
      }
      actEl.innerHTML = btns.join("");
      actEl.classList.remove("hidden");
    }
    await Promise.all([
      loadFacultyCompletedTopics(),
      typeof loadFacultyCurriculum === "function" ? loadFacultyCurriculum() : Promise.resolve(),
      typeof loadFacultyTopics === "function" ? loadFacultyTopics() : Promise.resolve(),
    ]);
  } catch (err) {
    showAlert("cnFeedback", err.message, true);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = origTxt; }
  }
});

// =========================================================
// CUSTOM PROJECT / FILE-UPLOAD ASSESSMENTS (Faculty)
// =========================================================
let _facCustomAsmCache = [];
let _activeCustomAsmId = "";

async function loadFacultyCustomAssessments() {
  const host = document.getElementById("facCustomAsmList");
  if (!host) return;
  try {
    const selBatch = document.getElementById("facCustomAsmBatchFilter")?.value || "";
    const qs = selBatch ? `?batch=${encodeURIComponent(selBatch)}` : "";
    const data = await apiFetch(`/api/faculty/custom-assessments${qs}`);
    _facCustomAsmCache = data.assessments || [];
    if (!_facCustomAsmCache.length) {
      host.innerHTML = `<p style="color:var(--muted);margin:0;font-size:0.84rem;">No custom project/file assessments assigned yet. Click <strong>+ Assign Custom Assessment</strong> to create one.</p>`;
      return;
    }
    host.innerHTML = _facCustomAsmCache.map((a) => {
      const dueTxt = a.due_date ? `Due: ${esc(a.due_date)}` : "No deadline";
      const courseTxt = a.course_name ? `${esc(a.course_name)} · ` : "";
      return `
        <div class="custom-asm-card">
          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap;">
            <div style="min-width:0;flex:1;">
              <strong style="font-size:0.95rem;">${esc(a.title)}</strong>
              <div style="font-size:0.78rem;color:var(--muted);margin-top:2px;">${courseTxt}Batch: <strong>${esc(a.batch_name)}</strong> · ${dueTxt} · Max ${Number(a.max_score || 100)} pts</div>
              <div style="font-size:0.82rem;color:#334155;margin-top:6px;white-space:pre-wrap;">${esc(a.description)}</div>
            </div>
            <div style="display:flex;flex-direction:column;align-items:flex-end;gap:6px;">
              <div style="display:flex;gap:6px;flex-wrap:wrap;">
                <span class="badge badge-info">Submitted: ${a.submitted_count} / ${a.expected_students || a.submitted_count}</span>
                ${a.reviewed_count > 0 ? `<span class="badge badge-success">Reviewed: ${a.reviewed_count}</span>` : ""}
              </div>
              <div style="display:flex;gap:6px;flex-wrap:wrap;">
                <button type="button" class="btn btn-primary btn-sm" onclick="openCustomAsmSubmissions('${escJs(a.id)}')">👁 View &amp; Review</button>
                <button type="button" class="btn btn-outline btn-sm" style="color:#b91c1c;border-color:#fecaca;" onclick="deleteCustomAssessment('${escJs(a.id)}', '${escJs(a.title)}')">Delete</button>
              </div>
            </div>
          </div>
        </div>`;
    }).join("");
  } catch (err) {
    host.innerHTML = `<p style="color:var(--muted);margin:0;font-size:0.84rem;">${esc(err.message)}</p>`;
  }
}

function openCustomAsmModal() {
  const modal = document.getElementById("customAsmModal");
  if (!modal) return;
  const sel = document.getElementById("caBatch");
  if (sel) {
    sel.innerHTML = `<option value="">-- Select Batch --</option>` +
      (facultyBatchesCache || []).map((b) => `<option value="${esc(b.name)}">${esc(b.name)} (${esc(b.donor || "")})</option>`).join("");
    const pre = _facSelectedBatch || document.getElementById("facCustomAsmBatchFilter")?.value || facultyBatchesCache[0]?.name || "";
    if (pre) sel.value = pre;
  }
  document.getElementById("caTitle").value = "";
  document.getElementById("caCourse").value = "";
  document.getElementById("caDueDate").value = "";
  document.getElementById("caMaxScore").value = "100";
  document.getElementById("caDesc").value = "";
  clearAlert("caFeedback");
  modal.classList.remove("hidden");
  setTimeout(() => document.getElementById("caTitle")?.focus(), 60);
}

function closeCustomAsmModal() {
  document.getElementById("customAsmModal")?.classList.add("hidden");
}

document.getElementById("customAsmForm")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  clearAlert("caFeedback");
  const btn = document.getElementById("caSubmitBtn");
  if (btn) { btn.disabled = true; btn.textContent = "Assigning..."; }
  try {
    const user = getUser() || {};
    const res = await apiFetch("/api/faculty/custom-assessments", {
      method: "POST",
      body: JSON.stringify({
        title: document.getElementById("caTitle").value.trim(),
        batch_name: document.getElementById("caBatch").value.trim(),
        course_name: document.getElementById("caCourse").value.trim(),
        due_date: document.getElementById("caDueDate").value.trim(),
        max_score: Number(document.getElementById("caMaxScore").value || 100),
        description: document.getElementById("caDesc").value.trim(),
        faculty_name: user.name || "",
      }),
    });
    showAlert("facCustomAsmFeedback", res.message);
    closeCustomAsmModal();
    await loadFacultyCustomAssessments();
  } catch (err) {
    showAlert("caFeedback", err.message, true);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = "Assign Assessment →"; }
  }
});

async function deleteCustomAssessment(id, title) {
  if (!confirm(`Delete custom assessment "${title}" and all its submissions?`)) return;
  try {
    await apiFetch(`/api/faculty/custom-assessments?id=${encodeURIComponent(id)}`, { method: "DELETE" });
    showAlert("facCustomAsmFeedback", `Deleted "${title}".`);
    await loadFacultyCustomAssessments();
  } catch (err) {
    showAlert("facCustomAsmFeedback", err.message, true);
  }
}

async function openCustomAsmSubmissions(asmId) {
  _activeCustomAsmId = asmId;
  const modal = document.getElementById("customAsmSubsModal");
  const body = document.getElementById("casBody");
  if (!modal || !body) return;
  clearAlert("casFeedback");
  body.innerHTML = `<p style="color:var(--muted);">Loading submissions...</p>`;
  modal.classList.remove("hidden");
  try {
    const data = await apiFetch(`/api/faculty/custom-assessments/submissions?assessment_id=${encodeURIComponent(asmId)}`);
    const a = data.assessment || {};
    const subs = data.submissions || [];
    const pending = data.pending_students || [];
    document.getElementById("casTitle").textContent = `📂 ${a.title || "Submissions"}`;
    document.getElementById("casMeta").textContent = `Batch: ${a.batch_name || ""} · ${subs.length} submitted · ${pending.length} pending · Max ${Number(a.max_score || 100)} pts`;

    const subsHtml = subs.length
      ? subs.map((s) => {
          const isRev = String(s.status || "").toLowerCase() === "reviewed";
          const fileBtn = s.file_url && /^https?:\/\//i.test(s.file_url)
            ? `<a href="${esc(s.file_url)}" target="_blank" rel="noopener" class="btn btn-outline btn-sm">↗ Open File (${esc(s.file_name || "Download")})</a>`
            : "";
          const linkBtn = s.external_url && /^https?:\/\//i.test(s.external_url)
            ? `<a href="${esc(s.external_url)}" target="_blank" rel="noopener" class="btn btn-outline btn-sm">🔗 Project Link</a>`
            : "";
          return `
            <div class="custom-asm-sub-card">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px;">
                <div><strong>${esc(s.student_name || s.student_email)}</strong> <span style="font-size:0.76rem;color:var(--muted);">(${esc(s.student_email)}) · ${esc(s.submitted_at)}</span></div>
                <span class="badge ${isRev ? "badge-success" : "badge-info"}">${isRev ? `Reviewed${s.score !== null && s.score !== undefined ? ` · ${s.score}/${Number(s.max_score || 100)}` : ""}` : "Submitted"}</span>
              </div>
              <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:6px;">${fileBtn}${linkBtn}</div>
              ${s.student_note ? `<div style="font-size:0.8rem;color:#334155;background:#f8fafc;padding:6px 10px;border-radius:8px;margin-bottom:8px;"><strong>Student note:</strong> ${esc(s.student_note)}</div>` : ""}
              <div style="display:grid;grid-template-columns:110px 1fr auto;gap:8px;align-items:center;">
                <input id="cas_score_${esc(s.id)}" type="number" step="0.5" min="0" max="${Number(s.max_score || 100)}" placeholder="Score" value="${s.score !== null && s.score !== undefined ? esc(s.score) : ""}" />
                <input id="cas_fb_${esc(s.id)}" type="text" placeholder="Optional feedback note for student..." value="${esc(s.faculty_feedback || "")}" />
                <button type="button" class="btn btn-primary btn-sm" style="white-space:nowrap;" onclick="saveCustomAsmReview('${escJs(s.id)}', this)">Save Review</button>
              </div>
            </div>`;
        }).join("")
      : `<p style="color:var(--muted);">No student submissions uploaded yet.</p>`;

    const pendingHtml = pending.length
      ? `<details style="margin-top:12px;">
           <summary style="cursor:pointer;font-size:0.82rem;font-weight:700;color:var(--muted);">Pending students (${pending.length})</summary>
           <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:8px;">${pending.map((p) => `<span class="badge badge-neutral">${esc(p.name)}</span>`).join("")}</div>
         </details>`
      : "";

    body.innerHTML = subsHtml + pendingHtml;
  } catch (err) {
    body.innerHTML = `<div class="alert alert-err show">${esc(err.message)}</div>`;
  }
}

function closeCustomAsmSubsModal() {
  document.getElementById("customAsmSubsModal")?.classList.add("hidden");
}

async function saveCustomAsmReview(subId, btn) {
  const scoreRaw = (document.getElementById(`cas_score_${subId}`)?.value || "").trim();
  const feedback = (document.getElementById(`cas_fb_${subId}`)?.value || "").trim();
  if (btn) { btn.disabled = true; btn.textContent = "Saving..."; }
  clearAlert("casFeedback");
  try {
    const res = await apiFetch("/api/faculty/custom-assessments/review", {
      method: "POST",
      body: JSON.stringify({
        submission_id: subId,
        score: scoreRaw === "" ? null : Number(scoreRaw),
        faculty_feedback: feedback,
      }),
    });
    showAlert("casFeedback", res.message);
    await Promise.all([loadFacultyCustomAssessments(), openCustomAsmSubmissions(_activeCustomAsmId)]);
  } catch (err) {
    showAlert("casFeedback", err.message, true);
    if (btn) { btn.disabled = false; btn.textContent = "Save Review"; }
  }
}


