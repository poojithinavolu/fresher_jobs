// =========================================================
// 4. ADMIN CONSOLE
// =========================================================
async function initAdminPortal() {
  const user = getUser() || {};
  const isSub = user.admin_tier === "sub";
  const lbl = document.getElementById("admSidebarUser");
  if (lbl) lbl.textContent = `${user.name || (isSub ? "Sub-Admin" : "Master Admin")} (${isSub ? "Sub-Admin" : "Master"})`;
  const admBtn = document.getElementById("admNavAdminsBtn");
  if (admBtn) admBtn.classList.toggle("hidden", isSub);
  const admMobBtn = document.getElementById("admMobAdminsItem");
  if (admMobBtn) admMobBtn.classList.toggle("hidden", isSub);
  await Promise.all([loadAdminAll(), loadAdminAttendanceSnapshot()]);
  if (!isSub) loadAdminUsers();
}

async function loadAdminAll() {
  try {
    const [ov, fac, bat, stu, top] = await Promise.all([
      apiFetch("/api/admin/overview"),
      apiFetch("/api/admin/faculty"),
      apiFetch("/api/admin/batches"),
      apiFetch("/api/admin/students"),
      apiFetch("/api/admin/topics"),
    ]);
    adminCache = {
      faculty: fac.faculty || [],
      batches: bat.batches || [],
      students: stu.students || [],
      topics: top.topics || [],
    };
    const s = ov.stats || {};
    document.getElementById("admKpiStudents").textContent = s.students || 0;
    document.getElementById("admKpiBatches").textContent = s.batches || 0;
    document.getElementById("admKpiFaculty").textContent = s.faculty || 0;
    document.getElementById("admKpiTopics").textContent = `${s.topics_covered || 0} / ${s.topics || 0}`;
    const admStrip = document.getElementById("admMobStatusStrip");
    if (admStrip) admStrip.innerHTML = `<span class="strip-dot"></span><span>${s.students || 0} Students</span><span class="strip-sep">|</span><span>${s.batches || 0} Batches · ${s.faculty || 0} Faculty</span>`;

    populateAdminDropdowns();
    renderAdminTables();
  } catch (err) {
    console.error("Admin load error:", err);
  }
}

function syncAdminBatchDonor(batchSelId, donorSelId, facSelId = "") {
  const bSel = document.getElementById(batchSelId);
  const opt = bSel?.selectedOptions?.[0];
  if (!opt) return;
  const donor = opt.getAttribute("data-donor") || "";
  const dSel = document.getElementById(donorSelId);
  if (dSel && donor) dSel.value = donor;
  if (facSelId) {
    const fEmail = opt.getAttribute("data-faculty-email") || "";
    const fSel = document.getElementById(facSelId);
    if (fSel && fEmail) fSel.value = fEmail;
  }
}

function parseCsvLine(line) {
  const out = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') { cur += '"'; i++; }
      else inQuotes = !inQuotes;
    } else if (ch === "," && !inQuotes) {
      out.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function populateAdminDropdowns() {
  const donorOpts = portalConfig.projects.map((p) => `<option value="${esc(p)}">${esc(p)}</option>`).join("");
  const facOpts = `<option value="">-- Select Faculty --</option>` + adminCache.faculty.map((f) => `<option value="${esc(f.email)}" data-name="${esc(f.name)}">${esc(f.name)} (${esc(f.email)})</option>`).join("");
  const batchOpts = `<option value="">-- Select Batch --</option>` + adminCache.batches.map((b) => `<option value="${esc(b.name)}" data-donor="${esc(b.donor)}" data-trainer="${esc(b.faculty_name)}" data-faculty-email="${esc(b.faculty_email || "")}">${esc(b.name)} (${esc(b.donor)})</option>`).join("");

  ["admTopicDonor", "admBatchDonor", "admStuDonor"].forEach((id) => { const el = document.getElementById(id); if (el) el.innerHTML = donorOpts; });
  ["admTopicFaculty", "admBatchFaculty"].forEach((id) => { const el = document.getElementById(id); if (el) el.innerHTML = facOpts; });
  ["admTopicBatch", "admStuBatch"].forEach((id) => { const el = document.getElementById(id); if (el) el.innerHTML = batchOpts; });

  document.getElementById("admCfgProjects").value = portalConfig.projects.join(", ");
  document.getElementById("admCfgYears").value = portalConfig.graduation_years.join(", ");
  document.getElementById("admCfgExp").value = portalConfig.experience_types.join(", ");
}

let admTopicPage = 1;
const ADM_TOPICS_PER_PAGE = 30;

function switchAdminBsTab(sub) {
  document.querySelectorAll("[data-adm-bs-tab]").forEach((btn) => {
    btn.classList.toggle("active", btn.getAttribute("data-adm-bs-tab") === sub);
  });
  document.getElementById("admBsBatchesCard")?.classList.toggle("hidden", sub !== "batches");
  document.getElementById("admBsStudentsCard")?.classList.toggle("hidden", sub !== "students");
  document.getElementById("admBsCreateWrap")?.classList.toggle("hidden", sub !== "create");
}

function renderAdminTopicsTable() {
  const q = (document.getElementById("admTopicSearch")?.value || "").trim().toLowerCase();
  const batchF = (document.getElementById("admTopicFilterBatch")?.value || "").trim().toLowerCase();
  const statusF = (document.getElementById("admTopicFilterStatus")?.value || "").trim();
  const filtered = adminCache.topics.filter((t) => {
    if (batchF && String(t.batch || "").trim().toLowerCase() !== batchF) return false;
    if (statusF && String(t.status || "Pending") !== statusF) return false;
    if (q && !`${t.subject} ${t.topic} ${t.donor} ${t.batch} ${t.faculty_name} ${t.faculty_email}`.toLowerCase().includes(q)) return false;
    return true;
  });
  const totalPages = Math.max(1, Math.ceil(filtered.length / ADM_TOPICS_PER_PAGE));
  if (admTopicPage > totalPages) admTopicPage = totalPages;
  const start = (admTopicPage - 1) * ADM_TOPICS_PER_PAGE;
  const pageRows = filtered.slice(start, start + ADM_TOPICS_PER_PAGE);

  const cntEl = document.getElementById("admTopicsCount");
  if (cntEl) cntEl.textContent = filtered.length === adminCache.topics.length ? filtered.length : `${filtered.length} / ${adminCache.topics.length}`;

  document.getElementById("admTopicsBody").innerHTML = pageRows.length
    ? pageRows.map((t) => `<tr><td><strong>${esc(t.subject)}</strong></td><td>${esc(t.topic)}</td><td>${esc(t.donor)}</td><td>${esc(t.batch || "All")}</td><td>${esc(t.faculty_name || t.faculty_email || "—")}</td><td><span class="badge ${t.status === "Covered" ? "badge-success" : "badge-warn"}">${esc(t.status)}</span></td></tr>`).join("")
    : `<tr><td colspan="6" style="color:var(--muted);">No topics match your filters.</td></tr>`;

  const pagEl = document.getElementById("admTopicsPagination");
  if (pagEl) {
    pagEl.innerHTML = filtered.length
      ? `<span>Showing <strong>${start + 1}–${start + pageRows.length}</strong> of <strong>${filtered.length}</strong> topics</span>` +
        `<div style="display:flex;gap:6px;align-items:center;">` +
        `<button type="button" class="btn btn-outline btn-sm" ${admTopicPage <= 1 ? "disabled" : ""} onclick="admTopicPage--;renderAdminTopicsTable()">← Prev</button>` +
        `<span>Page ${admTopicPage} / ${totalPages}</span>` +
        `<button type="button" class="btn btn-outline btn-sm" ${admTopicPage >= totalPages ? "disabled" : ""} onclick="admTopicPage++;renderAdminTopicsTable()">Next →</button>` +
        `</div>`
      : "";
  }
}

function renderAdminStudentsTable() {
  const q = (document.getElementById("admStuSearch")?.value || "").trim().toLowerCase();
  const filtered = adminCache.students.filter((s) => {
    if (!q) return true;
    return `${s.name} ${s.email} ${s.phone} ${s.batch} ${s.donor} ${s.trainer} ${s.skills} ${s.location}`.toLowerCase().includes(q);
  });
  const shown = filtered.slice(0, 150);
  const cntEl = document.getElementById("admStuCount");
  if (cntEl) cntEl.textContent = filtered.length === adminCache.students.length ? adminCache.students.length : `${filtered.length} / ${adminCache.students.length}`;
  const hintEl = document.getElementById("admStuShownHint");
  if (hintEl) {
    hintEl.textContent = filtered.length > shown.length
      ? `Showing ${shown.length} of ${filtered.length} matching students — refine your search to find specific records.`
      : `${filtered.length} student${filtered.length === 1 ? "" : "s"} shown`;
  }
  document.getElementById("admStudentsBody").innerHTML = shown.length
    ? shown.map((s) => `<tr><td><strong>${esc(s.name)}</strong></td><td>${esc(s.email)}</td><td>${esc(s.phone)}</td><td><span class="badge badge-purple">${esc(s.batch || "Unassigned")}</span></td><td>${esc(s.donor)}</td><td>${esc(s.trainer || "—")}</td></tr>`).join("")
    : `<tr><td colspan="6" style="color:var(--muted);">No matching students found.</td></tr>`;
}

function renderAdminTables() {
  const topBatchSel = document.getElementById("admTopicFilterBatch");
  if (topBatchSel) {
    const prev = topBatchSel.value;
    const tBatches = [...new Set(adminCache.topics.map((t) => t.batch).filter(Boolean))].sort();
    topBatchSel.innerHTML = `<option value="">All Batches</option>` + tBatches.map((b) => `<option value="${esc(b)}">${esc(b)}</option>`).join("");
    if (tBatches.includes(prev)) topBatchSel.value = prev;
  }
  renderAdminTopicsTable();

  document.getElementById("admBatchCount").textContent = adminCache.batches.length;
  const btCnt = document.getElementById("admBatchTabCnt");
  if (btCnt) btCnt.textContent = adminCache.batches.length;
  const stCnt = document.getElementById("admStuTabCnt");
  if (stCnt) stCnt.textContent = adminCache.students.length;
  document.getElementById("admBatchesBody").innerHTML = adminCache.batches.length
    ? adminCache.batches
        .map((b, idx) => {
          const g = b.geofence;
          const gpsHtml = g && g.geo_enabled
            ? `<span class="badge badge-success">ON · ${esc(g.radius_m)}m</span>${g.require_pin ? ` <span class="badge badge-purple">🔐 PIN</span>` : ""}<div style="font-size:0.74rem;color:var(--muted);margin-top:2px;">${esc(g.class_start_time)}–${esc(g.class_end_time)} IST${g.location_label ? ` · ${esc(g.location_label)}` : ""}</div>`
            : `<span class="badge badge-neutral">Off</span>`;
          return `<tr>
            <td><strong>${esc(b.name)}</strong><div style="font-size:0.74rem;color:var(--muted);">Start: ${esc(b.start_date || "—")}</div></td>
            <td>${esc(b.donor)}</td>
            <td>${esc(b.faculty_name || b.faculty_email || "—")}</td>
            <td><span class="badge badge-info">${b.student_count || 0} students</span></td>
            <td>${gpsHtml}</td>
            <td style="white-space:nowrap;">
              <button type="button" class="btn btn-outline btn-sm" onclick="openGeofenceModal(${idx})">📍 Geofence</button>
              <button type="button" class="btn btn-outline btn-sm" onclick="openGeoAttViewModal(${idx})">👁 Attendance</button>
            </td>
          </tr>`;
        })
        .join("")
    : `<tr><td colspan="6" style="color:var(--muted);">No batches created yet.</td></tr>`;

  renderAdminStudentsTable();

  document.getElementById("admFacultyBody").innerHTML = adminCache.faculty.length
    ? adminCache.faculty.map((f) => `<tr><td><strong>${esc(f.name)}</strong></td><td>${esc(f.email)}</td><td>${esc(f.subjects)}</td><td>${esc(f.donors)}</td><td><span class="badge badge-purple">${f.batch_count || 0}</span></td><td><span class="badge badge-info">${f.student_count || 0}</span></td><td><span class="badge badge-success">${esc(f.status)}</span></td></tr>`).join("")
    : `<tr><td colspan="7" style="color:var(--muted);">No faculty accounts yet.</td></tr>`;
}

document.getElementById("admFacultyForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = e.target.querySelector('button[type="submit"]');
  if (btn) { btn.disabled = true; btn.textContent = "Creating..."; }
  try {
    const data = await apiFetch("/api/admin/faculty", {
      method: "POST",
      body: JSON.stringify({
        name: document.getElementById("admFacName").value.trim(),
        email: document.getElementById("admFacEmail").value.trim(),
        password: document.getElementById("admFacPass").value.trim(),
        phone: document.getElementById("admFacPhone").value.trim(),
        subjects: document.getElementById("admFacSubjects").value.trim(),
        donors: document.getElementById("admFacDonors").value.trim(),
      }),
    });
    showAlert("admFacFeedback", data.message);
    e.target.reset();
    loadAdminAll();
  } catch (err) {
    showAlert("admFacFeedback", err.message, true);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = "Create Faculty Login"; }
  }
});

document.getElementById("admBatchForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = e.target.querySelector('button[type="submit"]');
  if (btn) { btn.disabled = true; btn.textContent = "Creating..."; }
  const facSel = document.getElementById("admBatchFaculty");
  try {
    const data = await apiFetch("/api/admin/batches", {
      method: "POST",
      body: JSON.stringify({
        name: document.getElementById("admBatchName").value.trim(),
        donor: document.getElementById("admBatchDonor").value,
        faculty_email: facSel.value,
        faculty_name: facSel.selectedOptions[0]?.getAttribute("data-name") || "",
        start_date: document.getElementById("admBatchStart").value,
      }),
    });
    showAlert("admBatchFeedback", data.message);
    e.target.reset();
    loadAdminAll();
  } catch (err) {
    showAlert("admBatchFeedback", err.message, true);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = "Create Batch"; }
  }
});

document.getElementById("admStudentUploadForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const batchSel = document.getElementById("admStuBatch");
  const batch = batchSel.value;
  const donor = document.getElementById("admStuDonor").value;
  const trainer = batchSel.selectedOptions[0]?.getAttribute("data-trainer") || "";
  const lines = document.getElementById("admStuBulkCsv").value.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const students = lines
    .map((line) => {
      const [name, email, phone, college, skills, location] = parseCsvLine(line);
      return { name, email, phone, college, skills, location };
    })
    .filter((s, idx) => !(idx === 0 && /^name$/i.test(s.name) && /^email$/i.test(s.email)));
  if (!students.length) return showAlert("admStuFeedback", "Paste at least one student row.", true);
  const btn = e.target.querySelector('button[type="submit"]');
  if (btn) { btn.disabled = true; btn.textContent = "Uploading..."; }
  try {
    const data = await apiFetch("/api/admin/students", {
      method: "POST",
      body: JSON.stringify({
        batch,
        donor,
        trainer,
        default_password: document.getElementById("admStuDefaultPw").value.trim() || "Quantum@123",
        students,
      }),
    });
    showAlert("admStuFeedback", data.message);
    document.getElementById("admStuBulkCsv").value = "";
    loadAdminAll();
  } catch (err) {
    showAlert("admStuFeedback", err.message, true);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = "Upload Students to Batch"; }
  }
});

document.getElementById("admTopicForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = e.target.querySelector('button[type="submit"]');
  if (btn) { btn.disabled = true; btn.textContent = "Uploading..."; }
  const facSel = document.getElementById("admTopicFaculty");
  try {
    const data = await apiFetch("/api/admin/topics", {
      method: "POST",
      body: JSON.stringify({
        subject: document.getElementById("admTopicSubject").value.trim(),
        donor: document.getElementById("admTopicDonor").value,
        batch: document.getElementById("admTopicBatch").value,
        faculty_email: facSel.value,
        faculty_name: facSel.selectedOptions[0]?.getAttribute("data-name") || "",
        topic: document.getElementById("admTopicList").value.trim(),
      }),
    });
    showAlert("admTopicFeedback", data.message);
    document.getElementById("admTopicList").value = "";
    loadAdminAll();
  } catch (err) {
    showAlert("admTopicFeedback", err.message, true);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = "Upload Topics"; }
  }
});

document.getElementById("admConfigForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = e.target.querySelector('button[type="submit"]');
  if (btn) { btn.disabled = true; btn.textContent = "Saving..."; }
  try {
    const data = await apiFetch("/api/student-config", {
      method: "POST",
      body: JSON.stringify({
        projects: document.getElementById("admCfgProjects").value.split(",").map((s) => s.trim()).filter(Boolean),
        graduation_years: document.getElementById("admCfgYears").value.split(",").map((s) => s.trim()).filter(Boolean),
        experience_types: document.getElementById("admCfgExp").value.split(",").map((s) => s.trim()).filter(Boolean),
      }),
    });
    portalConfig = {
      ...portalConfig,
      projects: data.projects || portalConfig.projects,
      graduation_years: data.graduation_years || portalConfig.graduation_years,
      experience_types: data.experience_types || portalConfig.experience_types,
    };
    showAlert("admCfgFeedback", "Portal donor & registration settings saved!");
    populateAdminDropdowns();
  } catch (err) {
    showAlert("admCfgFeedback", err.message, true);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = "Save Settings"; }
  }
});

// =========================================================
// MASTER ADMIN + 2 SUB-ADMINS
// =========================================================
async function loadAdminUsers() {
  const bodyEl = document.getElementById("admAdminsBody");
  if (!bodyEl) return;
  try {
    const data = await apiFetch("/api/admin/admins");
    const list = data.admins || [];
    const badge = document.getElementById("admTierCountBadge");
    if (badge) badge.textContent = `Master: ${data.master_count || 0}/1 · Sub-Admins: ${data.sub_count || 0}/${data.max_sub || 2}`;
    const isMaster = data.my_tier === "master";
    bodyEl.innerHTML = list.length
      ? list
          .map(
            (a) => `<tr>
              <td><strong>${esc(a.name)}</strong></td>
              <td>${esc(a.email)}</td>
              <td><span class="badge ${a.admin_tier === "master" ? "badge-purple" : "badge-info"}">${a.admin_tier === "master" ? "Master Admin" : "Sub-Admin"}</span></td>
              <td>${esc(a.created_at || "—")}</td>
              <td>${isMaster ? `<button type="button" class="btn btn-outline btn-sm" onclick="deleteAdminUser('${escJs(a.email)}')">Remove</button>` : "—"}</td>
            </tr>`
          )
          .join("")
      : `<tr><td colspan="5" style="color:var(--muted);">No named admin accounts yet (Master Passcode login is always active).</td></tr>`;
  } catch (err) {
    bodyEl.innerHTML = `<tr><td colspan="5" style="color:var(--muted);">${esc(err.message)}</td></tr>`;
  }
}

document.getElementById("admAdminCreateForm")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  clearAlert("admAdminsFeedback");
  try {
    const data = await apiFetch("/api/admin/admins", {
      method: "POST",
      body: JSON.stringify({
        name: document.getElementById("admNewName").value.trim(),
        email: document.getElementById("admNewEmail").value.trim(),
        password: document.getElementById("admNewPass").value.trim(),
        admin_tier: document.getElementById("admNewTier").value,
      }),
    });
    showAlert("admAdminsFeedback", data.message);
    e.target.reset();
    loadAdminUsers();
  } catch (err) {
    showAlert("admAdminsFeedback", err.message, true);
  }
});

async function deleteAdminUser(email) {
  if (!confirm(`Remove admin account "${email}"?`)) return;
  try {
    const data = await apiFetch("/api/admin/admins/delete", {
      method: "POST",
      body: JSON.stringify({ email }),
    });
    showAlert("admAdminsFeedback", data.message);
    loadAdminUsers();
  } catch (err) {
    showAlert("admAdminsFeedback", err.message, true);
  }
}

// =========================================================
// DAILY BATCH USAGE TRACKER & INACTIVITY ALERT EMAILS
// =========================================================
let _usageBatchesCache = [];

async function loadAdminUsage(dateOverride) {
  const dateInput = document.getElementById("admUsageDate");
  const targetDate = dateOverride || dateInput?.value || new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
  if (dateInput) dateInput.value = targetDate;
  try {
    const data = await apiFetch(`/api/admin/usage?date=${encodeURIComponent(targetDate)}`);
    const ov = data.overall || {};
    document.getElementById("admUsgStuPct").textContent = `${ov.students_pct || 0}%`;
    document.getElementById("admUsgStuSub").textContent = `${ov.students_active || 0} / ${ov.students_total || 0} active`;
    document.getElementById("admUsgFacPct").textContent = `${ov.faculty_pct || 0}%`;
    document.getElementById("admUsgFacSub").textContent = `${ov.faculty_active || 0} / ${ov.faculty_total || 0} active`;

    const qd = document.getElementById("admUsageQuickDates");
    if (qd) {
      qd.innerHTML = (data.quick_dates || [])
        .map((d) => `<button type="button" class="btn ${d === data.date ? "btn-primary" : "btn-outline"} btn-sm" onclick="loadAdminUsage('${esc(d)}')">${esc(d)}</button>`)
        .join("");
    }

    _usageBatchesCache = data.batches || [];
    document.getElementById("admUsageBatchesBody").innerHTML = _usageBatchesCache.length
      ? _usageBatchesCache
          .map(
            (b, i) => `<tr>
              <td><strong>${esc(b.batch_name)}</strong></td>
              <td>${esc(b.donor)}</td>
              <td><span class="badge ${b.student_pct >= 70 ? "badge-success" : b.student_pct >= 30 ? "badge-info" : "badge-warn"}">${b.student_pct}%</span> <span style="font-size:0.78rem;color:var(--muted);">(${b.student_active}/${b.student_total})</span></td>
              <td>${b.faculty_email ? `<span class="badge ${b.faculty_active ? "badge-success" : "badge-warn"}">${b.faculty_active ? "100% Active" : "0% Inactive"}</span>` : "—"}</td>
              <td><button type="button" class="btn btn-outline btn-sm" onclick="showUsageBatchDetail(${i})">View Roster</button></td>
            </tr>`
          )
          .join("")
      : `<tr><td colspan="5" style="color:var(--muted);">No batches found.</td></tr>`;
    document.getElementById("admUsageDetailBox")?.classList.add("hidden");
  } catch (err) {
    document.getElementById("admUsageBatchesBody").innerHTML = `<tr><td colspan="5">${esc(err.message)}</td></tr>`;
  }
}

function showUsageBatchDetail(idx) {
  const b = _usageBatchesCache[idx];
  const box = document.getElementById("admUsageDetailBox");
  if (!b || !box) return;
  box.classList.remove("hidden");
  const actList = b.active_students.length
    ? b.active_students.map((s) => `<span class="badge badge-success" style="margin:2px;">${esc(s.name)} (${s.hits}×)</span>`).join("")
    : `<span style="color:var(--muted);font-size:0.82rem;">None</span>`;
  const inactList = b.inactive_students.length
    ? b.inactive_students.map((s) => `<span class="badge badge-warn" style="margin:2px;">${esc(s.name)}</span>`).join("")
    : `<span style="color:var(--muted);font-size:0.82rem;">None</span>`;
  box.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
      <strong>${esc(b.batch_name)} — Faculty: ${esc(b.faculty_name || b.faculty_email || "—")} (${b.faculty_active ? "Active" : "Inactive"})</strong>
      <button type="button" class="btn btn-outline btn-sm" onclick="document.getElementById('admUsageDetailBox').classList.add('hidden')">✕</button>
    </div>
    <div style="margin-bottom:8px;"><div style="font-size:0.78rem;font-weight:700;margin-bottom:4px;">Active Students (${b.active_students.length})</div>${actList}</div>
    <div><div style="font-size:0.78rem;font-weight:700;margin-bottom:4px;">Did Not Log In (${b.inactive_students.length})</div>${inactList}</div>`;
}

async function loadAdminInactive() {
  const days = Number(document.getElementById("admInactDays")?.value) || 3;
  try {
    const data = await apiFetch(`/api/admin/usage-inactive?days=${days}`);
    const users = data.users || [];
    document.getElementById("admInactBody").innerHTML = users.length
      ? users
          .slice(0, 80)
          .map(
            (u) => `<tr>
              <td><strong>${esc(u.name)}</strong><div style="font-size:0.74rem;color:var(--muted);">${esc(u.email)}</div></td>
              <td><span class="badge ${u.role === "faculty" ? "badge-purple" : "badge-info"}">${esc(u.role)}</span></td>
              <td>${esc(u.batch || "—")}</td>
              <td>${esc(u.last_active)}</td>
              <td><span class="badge badge-warn">${u.days_inactive === 999 ? "Never" : `${u.days_inactive}d`}</span></td>
              <td>${u.alerted_today ? `<span class="badge badge-success">Sent Today</span>` : `<span class="badge badge-neutral">Pending</span>`}</td>
            </tr>`
          )
          .join("")
      : `<tr><td colspan="6" style="color:var(--muted);">Everyone has used the platform within the last ${days} day(s)!</td></tr>`;
  } catch (err) {
    document.getElementById("admInactBody").innerHTML = `<tr><td colspan="6">${esc(err.message)}</td></tr>`;
  }
}

async function sendInactivityAlerts() {
  const days = Number(document.getElementById("admInactDays")?.value) || 3;
  if (!confirm(`Send reminder alert emails via Brevo to all Students & Faculty inactive for ≥ ${days} days (skipping anyone already emailed today)?`)) return;
  clearAlert("admInactFeedback");
  try {
    const data = await apiFetch("/api/admin/send-inactivity-alerts", {
      method: "POST",
      body: JSON.stringify({ days }),
    });
    showAlert("admInactFeedback", data.message || "Alerts processed!");
    loadAdminInactive();
  } catch (err) {
    showAlert("admInactFeedback", err.message, true);
  }
}

// =========================================================
// WEEKLY ANONYMOUS FEEDBACK ANALYTICS (ADMIN + SHARE TO FACULTY)
// =========================================================
async function loadAdminFeedback() {
  const bSel = document.getElementById("admFbBatchFilter");
  const wSel = document.getElementById("admFbWeekFilter");
  const bodyEl = document.getElementById("admFeedbackBody");
  if (!bodyEl) return;
  const selBatch = bSel?.value || "";
  const selWeek = wSel?.value || "";
  try {
    const data = await apiFetch(`/api/admin/feedback-analytics?batch=${encodeURIComponent(selBatch)}&week=${encodeURIComponent(selWeek)}`);
    if (bSel) {
      bSel.innerHTML = `<option value="">All Batches</option>` + (data.batches || []).map((b) => `<option value="${esc(b)}" ${b === selBatch ? "selected" : ""}>${esc(b)}</option>`).join("");
    }
    if (wSel) {
      wSel.innerHTML = `<option value="">All Weeks</option>` + (data.weeks || []).map((w) => `<option value="${esc(w)}" ${w === selWeek ? "selected" : ""}>${esc(w)}</option>`).join("");
    }
    const groups = data.by_batch || [];
    if (!groups.length) {
      bodyEl.innerHTML = `<p style="color:var(--muted);margin:0;">No anonymous feedback responses found for the selected filters.</p>`;
      return;
    }
    bodyEl.innerHTML =
      (groups.length > 1 ? renderFeedbackSummaryHtml(data.overall, "Overall Across Filtered Batches") : "") +
      groups
        .map((g) => {
          const shareBtn = `<button type="button" class="btn btn-primary btn-sm" onclick="shareFeedbackWithFaculty('${escJs(g.batch_name)}','${escJs(selWeek)}','${escJs(g.faculty_email || "")}')">📧 Share Report with Faculty</button>`;
          return renderFeedbackSummaryHtml(g, `${g.batch_name} — Faculty: ${g.faculty_name || g.faculty_email || "Unassigned"}`, shareBtn);
        })
        .join("");
  } catch (err) {
    bodyEl.innerHTML = `<p style="color:var(--muted);">${esc(err.message)}</p>`;
  }
}

async function shareFeedbackWithFaculty(batchName, weekKey, facultyEmail) {
  if (!confirm(`Email the consolidated anonymous feedback report for "${batchName}" to its assigned faculty?`)) return;
  clearAlert("admFbFeedback");
  try {
    const res = await apiFetch("/api/admin/share-feedback-faculty", {
      method: "POST",
      body: JSON.stringify({ batch_name: batchName, week_key: weekKey, faculty_email: facultyEmail }),
    });
    showAlert("admFbFeedback", res.message);
  } catch (err) {
    showAlert("admFbFeedback", err.message, true);
  }
}

// =========================================================
// CSR DAILY BATCH PHOTO PROOFS (Admin Audit & Export)
// =========================================================
let _admClassPhotosCache = [];

async function loadAdminClassPhotos() {
  const dateInput = document.getElementById("admProofDate");
  const donorSel = document.getElementById("admProofDonor");
  const batchSel = document.getElementById("admProofBatch");
  const sumEl = document.getElementById("admProofSummary");
  const missEl = document.getElementById("admProofMissing");
  const gridEl = document.getElementById("admProofGrid");
  if (!gridEl) return;

  if (dateInput && !dateInput.dataset.init) {
    dateInput.value = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
    dateInput.dataset.init = "1";
  }
  if (donorSel && donorSel.options.length <= 1) {
    const donors = [...new Set([...(adminCache.batches || []).map((b) => b.donor), ...(portalConfig.projects || [])].filter(Boolean))].sort();
    donorSel.innerHTML = `<option value="">All Donors</option>` + donors.map((d) => `<option value="${esc(d)}">${esc(d)}</option>`).join("");
  }
  if (batchSel && batchSel.options.length <= 1) {
    const batches = [...new Set((adminCache.batches || []).map((b) => b.name).filter(Boolean))].sort();
    batchSel.innerHTML = `<option value="">All Batches</option>` + batches.map((b) => `<option value="${esc(b)}">${esc(b)}</option>`).join("");
  }

  const dateVal = dateInput?.value || "all";
  const donorVal = donorSel?.value || "";
  const batchVal = batchSel?.value || "";
  gridEl.innerHTML = `<p style="color:var(--muted);">Loading class proofs...</p>`;

  try {
    const qs = new URLSearchParams({ date: dateVal });
    if (donorVal) qs.set("donor", donorVal);
    if (batchVal) qs.set("batch", batchVal);
    const data = await apiFetch(`/api/admin/class-photos?${qs.toString()}`);
    const photos = data.photos || [];
    const missing = data.missing_batches || [];
    const s = data.summary || {};
    _admClassPhotosCache = photos;

    if (sumEl) {
      sumEl.innerHTML =
        `<span class="badge badge-info">Batches Covered: ${s.uploaded_batches || 0} / ${s.total_batches || 0}</span>` +
        `<span class="badge ${s.missing_batches ? "badge-warn" : "badge-success"}">Missing Proof: ${s.missing_batches || 0}</span>` +
        `<span class="badge badge-success">Photos Logged: ${s.total_photos || 0}</span>`;
    }
    if (missEl) {
      if (missing.length && dateVal !== "all") {
        missEl.className = "alert alert-err show";
        const chips = missing
          .map((b) => `<span style="display:inline-flex;align-items:center;gap:4px;padding:3px 9px;border-radius:999px;background:#fff;border:1px solid #fca5a5;color:#991b1b;font-size:0.75rem;font-weight:600;">${esc(b.name)} <span style="opacity:0.7;font-weight:500;">· ${esc(b.faculty_name || b.faculty_email || "Unassigned")}</span></span>`)
          .join("");
        missEl.innerHTML = `<details ${missing.length <= 6 ? "open" : ""}>
          <summary style="cursor:pointer;font-weight:800;user-select:none;">⚠️ Missing Daily Proof (${missing.length}) on ${esc(dateVal)} — click to ${missing.length <= 6 ? "hide" : "expand"}</summary>
          <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:10px;">${chips}</div>
        </details>`;
      } else {
        missEl.className = "alert";
        missEl.innerHTML = "";
      }
    }
    gridEl.innerHTML = photos.length
      ? photos.map((p) => {
          const gpsBadge = p.inside_geofence === 1
            ? `<span class="badge badge-success">GPS ✓ (${p.dist_m}m)</span>`
            : p.inside_geofence === 0
              ? `<span class="badge badge-warn">GPS ${p.dist_m}m</span>`
              : p.lat !== null && p.lat !== undefined
                ? `<span class="badge badge-info">GPS Tagged</span>`
                : `<span class="badge badge-neutral">No GPS</span>`;
          return `
            <div style="border:1px solid var(--border);border-radius:12px;padding:12px;background:#fff;display:flex;flex-direction:column;gap:6px;">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">
                <strong style="font-size:0.88rem;">${esc(p.batch_name)}</strong>
                ${gpsBadge}
              </div>
              <div style="font-size:0.78rem;color:var(--muted);">${esc(p.donor || "CSR")} · ${esc(p.session_slot || "Full Day")} · ${esc(p.att_date)}</div>
              <div style="font-size:0.8rem;">Trainer: <strong>${esc(p.faculty_name || p.faculty_email)}</strong> · Present: <strong>${p.present_count || 0}/${p.total_count || 0}</strong></div>
              ${p.note ? `<div style="font-size:0.78rem;color:#334155;">📝 ${esc(p.note)}</div>` : ""}
              <div style="font-size:0.72rem;color:var(--muted);">Uploaded: ${esc(p.uploaded_at || "")}</div>
              <div style="display:flex;gap:6px;margin-top:4px;flex-wrap:wrap;">
                <a href="${esc(p.file_url)}" target="_blank" rel="noopener" class="btn btn-primary btn-sm">🖼️ Open Photo</a>
                ${p.folder_url ? `<a href="${esc(p.folder_url)}" target="_blank" rel="noopener" class="btn btn-outline btn-sm">📁 Folder</a>` : ""}
              </div>
            </div>`;
        }).join("")
      : `<p style="color:var(--muted);margin:0;grid-column:1/-1;text-align:center;padding:18px 8px;">No class proof photos uploaded for the selected filters.</p>`;
  } catch (err) {
    gridEl.innerHTML = `<div class="alert alert-err show">${esc(err.message)}</div>`;
  }
}

function exportAdminClassPhotosCsv() {
  if (!_admClassPhotosCache.length) {
    alert("No photos to export for the current filter.");
    return;
  }
  const cols = ["att_date", "donor", "batch_name", "session_slot", "faculty_name", "faculty_email", "present_count", "total_count", "lat", "lng", "dist_m", "inside_geofence", "note", "uploaded_at", "file_url", "folder_url"];
  const escCsv = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const csv = [cols.join(","), ..._admClassPhotosCache.map((r) => cols.map((c) => escCsv(r[c])).join(","))].join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `csr_class_proofs_${document.getElementById("admProofDate")?.value || "all"}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}

// =========================================================
// ADMIN ATTENDANCE SNAPSHOT (Batch-wise + City-wise Pie Charts)
// =========================================================
let _admAttRange = "7";
let _admAttCity = "";
let _admAttSnapCache = null;

function setAdminAttRange(range) {
  _admAttRange = range || "7";
  document.querySelectorAll("[data-adm-att-range]").forEach((btn) => {
    btn.classList.toggle("active", btn.getAttribute("data-adm-att-range") === _admAttRange);
  });
  loadAdminAttendanceSnapshot();
}

function setAdminAttCity(city) {
  _admAttCity = city || "";
  const sel = document.getElementById("admAttCityFilter");
  if (sel && sel.value !== _admAttCity) sel.value = _admAttCity;
  loadAdminAttendanceSnapshot();
}

async function loadAdminAttendanceSnapshot() {
  const bodyEl = document.getElementById("admAttSnapBody");
  if (!bodyEl) return;
  try {
    const qs = new URLSearchParams({ range: _admAttRange });
    if (_admAttCity) qs.set("city", _admAttCity);
    const data = await apiFetch(`/api/admin/attendance-snapshot?${qs.toString()}`);
    _admAttSnapCache = data;
    const citySel = document.getElementById("admAttCityFilter");
    if (citySel && Array.isArray(data.cities)) {
      const prev = _admAttCity;
      citySel.innerHTML = `<option value="">All Cities</option>` +
        data.cities.map((c) => `<option value="${esc(c.city)}">${esc(c.city)} (${c.students})</option>`).join("");
      if (data.cities.some((c) => c.city.toLowerCase() === prev.toLowerCase())) {
        citySel.value = data.cities.find((c) => c.city.toLowerCase() === prev.toLowerCase()).city;
      } else {
        citySel.value = "";
      }
    }
    renderAdminAttSnapshot();
  } catch (err) {
    bodyEl.innerHTML = `<div class="alert alert-err show">${esc(err.message)}</div>`;
  }
}

function renderAdminAttSnapshot() {
  const bodyEl = document.getElementById("admAttSnapBody");
  const metaEl = document.getElementById("admAttSnapMeta");
  const data = _admAttSnapCache;
  if (!bodyEl || !data) return;

  const onlyActive = Boolean(document.getElementById("admAttOnlyActive")?.checked);
  const ov = data.overall || {};
  const cities = data.cities || [];
  let batches = Array.isArray(data.batches) ? data.batches : [];
  if (onlyActive) batches = batches.filter((b) => b.has_data);

  if (metaEl) {
    const cityTxt = data.city_filter ? ` · City: ${data.city_filter}` : "";
    metaEl.textContent = `${data.range_label || ""}${cityTxt} · ${ov.days_tracked || 0} day${ov.days_tracked === 1 ? "" : "s"} tracked · ${ov.marked_records || 0} marked record${ov.marked_records === 1 ? "" : "s"}`;
  }

  const overallPie = buildDonutPieHtml(
    [
      { label: "Present", value: ov.present || 0, color: "#10b981" },
      { label: "Half Day", value: ov.half_day || 0, color: "#f59e0b" },
      { label: "Absent", value: ov.absent || 0, color: "#ef4444" },
      { label: "Not Marked", value: ov.not_marked || 0, color: "#cbd5e1" },
    ],
    ov.marked_records > 0 ? `${ov.attendance_rate_pct}%` : "0%",
    ov.marked_records > 0 ? "Att Rate" : "No Logs",
    136,
    22
  );

  const cityCardsHtml = cities.length
    ? cities
        .map((c) => {
          const total = Math.max(1, (c.present || 0) + (c.half_day || 0) + (c.absent || 0) + (c.not_marked || 0));
          const isActive = _admAttCity && _admAttCity.toLowerCase() === c.city.toLowerCase();
          return `
            <button type="button" class="adm-city-pill ${isActive ? "active" : ""}" onclick="setAdminAttCity('${escJs(isActive ? "" : c.city)}')">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                <strong style="font-size:0.82rem;">📍 ${esc(c.city)}</strong>
                <span class="badge ${c.marked_records > 0 ? (c.attendance_rate_pct >= 75 ? "badge-success" : "badge-warn") : "badge-neutral"}" style="font-size:0.68rem;">${c.marked_records > 0 ? `${c.attendance_rate_pct}%` : "—"}</span>
              </div>
              <div style="font-size:0.72rem;color:var(--muted);margin-top:2px;">${c.students} stu · P:${c.present} HD:${c.half_day} A:${c.absent}</div>
              <div class="adm-mini-stack">
                <div style="width:${((c.present || 0) / total) * 100}%;background:#10b981;"></div>
                <div style="width:${((c.half_day || 0) / total) * 100}%;background:#f59e0b;"></div>
                <div style="width:${((c.absent || 0) / total) * 100}%;background:#ef4444;"></div>
              </div>
            </button>`;
        })
        .join("")
    : `<p style="color:var(--muted);font-size:0.82rem;margin:0;">No city data available yet.</p>`;

  const batchCardsHtml = batches.length
    ? batches
        .map((b) => {
          const pie = buildDonutPieHtml(
            [
              { label: "Present", value: b.present || 0, color: "#10b981" },
              { label: "Half Day", value: b.half_day || 0, color: "#f59e0b" },
              { label: "Absent", value: b.absent || 0, color: "#ef4444" },
              { label: "Not Marked", value: b.not_marked || 0, color: "#cbd5e1" },
            ],
            b.has_data ? `${b.attendance_rate_pct}%` : "—",
            b.has_data ? "Rate" : "No Logs",
            96,
            16
          );
          return `
            <div class="adm-batch-snap-card ${b.has_data ? "has-data" : ""}">
              <div>
                <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:6px;">
                  <strong style="font-size:0.86rem;line-height:1.25;">${esc(b.batch_name)}</strong>
                  <span class="badge badge-neutral" style="font-size:0.66rem;">${esc(b.city || "Unspecified")}</span>
                </div>
                <div style="font-size:0.73rem;color:var(--muted);margin-top:2px;">${esc(b.donor || "—")} · ${esc(b.faculty_name || "Unassigned")}</div>
              </div>
              <div class="adm-snap-body">
                ${pie}
                <div class="adm-snap-legend">
                  <div class="adm-snap-leg-row"><span><span class="legend-dot" style="background:#10b981;"></span>Present</span><strong>${b.present || 0}</strong></div>
                  <div class="adm-snap-leg-row"><span><span class="legend-dot" style="background:#f59e0b;"></span>Half Day</span><strong>${b.half_day || 0}</strong></div>
                  <div class="adm-snap-leg-row"><span><span class="legend-dot" style="background:#ef4444;"></span>Absent</span><strong>${b.absent || 0}</strong></div>
                  <div class="adm-snap-leg-row"><span><span class="legend-dot" style="background:#cbd5e1;"></span>Not Marked</span><strong>${b.not_marked || 0}</strong></div>
                </div>
              </div>
              <div style="display:flex;justify-content:space-between;font-size:0.71rem;color:var(--muted);border-top:1px solid #f1f5f9;padding-top:6px;">
                <span>Students: <strong>${b.total_students || 0}</strong></span>
                <span>Days: <strong>${b.days_tracked || 0}</strong> · Logs: <strong>${b.marked_records || 0}</strong></span>
              </div>
            </div>`;
        })
        .join("")
    : `<div style="grid-column:1/-1;text-align:center;color:var(--muted);padding:16px;font-size:0.85rem;">No batches match the selected filters${onlyActive ? " — uncheck 'With logs only' to view all batches." : "."}</div>`;

  bodyEl.innerHTML = `
    <div class="adm-att-top-grid">
      <div class="adm-att-overall-box">
        ${overallPie}
        <div class="adm-snap-legend" style="min-width:130px;">
          <div style="font-size:0.76rem;font-weight:800;color:#0f172a;margin-bottom:2px;">Overall Snapshot</div>
          <div class="adm-snap-leg-row"><span><span class="legend-dot" style="background:#10b981;"></span>Present</span><strong>${ov.present || 0}</strong></div>
          <div class="adm-snap-leg-row"><span><span class="legend-dot" style="background:#f59e0b;"></span>Half Day</span><strong>${ov.half_day || 0}</strong></div>
          <div class="adm-snap-leg-row"><span><span class="legend-dot" style="background:#ef4444;"></span>Absent</span><strong>${ov.absent || 0}</strong></div>
          <div class="adm-snap-leg-row"><span><span class="legend-dot" style="background:#cbd5e1;"></span>Not Marked</span><strong>${ov.not_marked || 0}</strong></div>
          ${!ov.marked_records && _admAttRange !== "all" ? `<button type="button" class="btn btn-outline btn-sm" style="margin-top:6px;padding:3px 8px;font-size:0.7rem;" onclick="setAdminAttRange('${_admAttRange === "today" ? "7" : _admAttRange === "7" ? "15" : "all"}')">No logs here → Try ${_admAttRange === "today" ? "Weekly" : _admAttRange === "7" ? "15 Days" : "All Time"}</button>` : ""}
        </div>
      </div>
      <div>
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;gap:8px;flex-wrap:wrap;">
          <strong style="font-size:0.84rem;">City-Wise Breakdown <span style="font-weight:500;color:var(--muted);font-size:0.75rem;">(click a city to filter)</span></strong>
          ${_admAttCity ? `<button type="button" class="btn btn-outline btn-sm" style="padding:2px 8px;font-size:0.72rem;" onclick="setAdminAttCity('')">✕ Clear City</button>` : ""}
        </div>
        <div class="adm-city-grid">${cityCardsHtml}</div>
      </div>
    </div>
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;gap:8px;flex-wrap:wrap;">
      <strong style="font-size:0.86rem;">Per-Batch Snapshots <span class="badge badge-info">${batches.length}</span></strong>
      <span style="font-size:0.74rem;color:var(--muted);">Batches with recent attendance logs are listed first</span>
    </div>
    <div class="adm-batch-snap-grid">${batchCardsHtml}</div>`;
}


