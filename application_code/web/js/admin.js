// =========================================================
// 4. ADMIN CONSOLE
// =========================================================
async function initAdminPortal() {
  await loadAdminAll();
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

function populateAdminDropdowns() {
  const donorOpts = portalConfig.projects.map((p) => `<option value="${esc(p)}">${esc(p)}</option>`).join("");
  const facOpts = `<option value="">-- Select Faculty --</option>` + adminCache.faculty.map((f) => `<option value="${esc(f.email)}" data-name="${esc(f.name)}">${esc(f.name)} (${esc(f.email)})</option>`).join("");
  const batchOpts = `<option value="">-- Select Batch --</option>` + adminCache.batches.map((b) => `<option value="${esc(b.name)}" data-donor="${esc(b.donor)}" data-trainer="${esc(b.faculty_name)}">${esc(b.name)} (${esc(b.donor)})</option>`).join("");

  ["admTopicDonor", "admBatchDonor", "admStuDonor"].forEach((id) => { const el = document.getElementById(id); if (el) el.innerHTML = donorOpts; });
  ["admTopicFaculty", "admBatchFaculty"].forEach((id) => { const el = document.getElementById(id); if (el) el.innerHTML = facOpts; });
  ["admTopicBatch", "admStuBatch"].forEach((id) => { const el = document.getElementById(id); if (el) el.innerHTML = batchOpts; });

  document.getElementById("admCfgProjects").value = portalConfig.projects.join(", ");
  document.getElementById("admCfgYears").value = portalConfig.graduation_years.join(", ");
  document.getElementById("admCfgExp").value = portalConfig.experience_types.join(", ");
}

function renderAdminTables() {
  document.getElementById("admTopicsBody").innerHTML = adminCache.topics.length
    ? adminCache.topics.map((t) => `<tr><td><strong>${esc(t.subject)}</strong></td><td>${esc(t.topic)}</td><td>${esc(t.donor)}</td><td>${esc(t.batch || "All")}</td><td>${esc(t.faculty_name || t.faculty_email || "—")}</td><td><span class="badge ${t.status === "Covered" ? "badge-success" : "badge-warn"}">${esc(t.status)}</span></td></tr>`).join("")
    : `<tr><td colspan="6" style="color:var(--muted);">No topics uploaded yet.</td></tr>`;

  document.getElementById("admBatchCount").textContent = adminCache.batches.length;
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

  document.getElementById("admStuCount").textContent = adminCache.students.length;
  document.getElementById("admStudentsBody").innerHTML = adminCache.students.length
    ? adminCache.students.slice(0, 100).map((s) => `<tr><td><strong>${esc(s.name)}</strong></td><td>${esc(s.email)}</td><td>${esc(s.phone)}</td><td><span class="badge badge-purple">${esc(s.batch || "Unassigned")}</span></td><td>${esc(s.donor)}</td><td>${esc(s.trainer || "—")}</td></tr>`).join("")
    : `<tr><td colspan="6" style="color:var(--muted);">No students yet.</td></tr>`;

  document.getElementById("admFacultyBody").innerHTML = adminCache.faculty.length
    ? adminCache.faculty.map((f) => `<tr><td><strong>${esc(f.name)}</strong></td><td>${esc(f.email)}</td><td>${esc(f.subjects)}</td><td>${esc(f.donors)}</td><td><span class="badge badge-purple">${f.batch_count || 0}</span></td><td><span class="badge badge-info">${f.student_count || 0}</span></td><td><span class="badge badge-success">${esc(f.status)}</span></td></tr>`).join("")
    : `<tr><td colspan="7" style="color:var(--muted);">No faculty accounts yet.</td></tr>`;
}

document.getElementById("admFacultyForm").addEventListener("submit", async (e) => {
  e.preventDefault();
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
  }
});

document.getElementById("admBatchForm").addEventListener("submit", async (e) => {
  e.preventDefault();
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
  }
});

document.getElementById("admStudentUploadForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const batchSel = document.getElementById("admStuBatch");
  const batch = batchSel.value;
  const donor = document.getElementById("admStuDonor").value;
  const trainer = batchSel.selectedOptions[0]?.getAttribute("data-trainer") || "";
  const lines = document.getElementById("admStuBulkCsv").value.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const students = lines.map((line) => {
    const [name, email, phone, college, skills, location] = line.split(",").map((x) => (x || "").trim());
    return { name, email, phone, college, skills, location };
  });
  if (!students.length) return showAlert("admStuFeedback", "Paste at least one student row.", true);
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
  }
});

document.getElementById("admTopicForm").addEventListener("submit", async (e) => {
  e.preventDefault();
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
  }
});

document.getElementById("admConfigForm").addEventListener("submit", async (e) => {
  e.preventDefault();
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
      projects: data.projects || portalConfig.projects,
      graduation_years: data.graduation_years || portalConfig.graduation_years,
      experience_types: data.experience_types || portalConfig.experience_types,
    };
    showAlert("admCfgFeedback", "Portal donor & registration settings saved!");
    populateAdminDropdowns();
  } catch (err) {
    showAlert("admCfgFeedback", err.message, true);
  }
});


