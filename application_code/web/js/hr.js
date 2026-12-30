// =========================================================
// 3. HR TEAM PORTAL
// =========================================================
async function initHrPortal() {
  renderPills("cityPills", DEFAULT_CITIES);
  renderPills("rolePills", DEFAULT_ROLES);
  renderPills("sitePills", DEFAULT_SITES);
  loadStatus();
  loadHrJobs();
}

function renderPills(containerId, items) {
  document.getElementById(containerId).innerHTML = items
    .map((x) => `<span class="pill" data-val="${esc(x)}" onclick="this.classList.toggle('selected')">${esc(x)}</span>`)
    .join("");
}

function toggleGroup(group, state) {
  const id = group === "cities" ? "cityPills" : group === "roles" ? "rolePills" : "sitePills";
  document.querySelectorAll(`#${id} .pill`).forEach((p) => p.classList.toggle("selected", state));
}

function addKeyword(kw) {
  const el = document.getElementById("keywordsInput");
  const cur = el.value.split(",").map((s) => s.trim()).filter(Boolean);
  if (!cur.includes(kw)) cur.push(kw);
  el.value = cur.join(", ");
}

document.getElementById("scrapeForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  clearAlert("formFeedback");
  const submitBtn = document.getElementById("submitBtn");
  if (submitBtn && submitBtn.disabled) return;
  if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = "Dispatching..."; }
  const cities = [...document.querySelectorAll("#cityPills .pill.selected")].map((p) => p.dataset.val);
  const customCities = document.getElementById("customCities").value.split(",").map((s) => s.trim()).filter(Boolean);
  const roles = [...document.querySelectorAll("#rolePills .pill.selected")].map((p) => p.dataset.val);
  const sites = [...document.querySelectorAll("#sitePills .pill.selected")].map((p) => p.dataset.val);
  const keywords = document.getElementById("keywordsInput").value.trim();
  const hours = document.getElementById("hoursSelect").value || "24";
  const limit = document.getElementById("limitInput").value || "25";

  try {
    const data = await apiFetch("/api/trigger", {
      method: "POST",
      body: JSON.stringify({
        locations: [...cities, ...customCities].join(", "),
        roles: roles.join(", "),
        keywords,
        sites: sites.join(", "),
        lookback_hours: hours,
        results_limit: limit,
        send_alerts: document.getElementById("sendAlertsCheck").checked,
        with_interview_docs: document.getElementById("interviewDocsCheck").checked,
      }),
    });
    showAlert("formFeedback", data.message || "Scraper started on cloud runners!");
    loadStatus();
  } catch (err) {
    showAlert("formFeedback", err.message, true);
  } finally {
    if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = "🚀 Start Job Scrape"; }
  }
});

let statusPollTimer = null;
async function loadStatus() {
  try {
    const data = await apiFetch("/api/status");
    const runs = data.runs || [];
    const active = runs.some((r) => r.status === "in_progress" || r.status === "queued");
    document.getElementById("activeWarning").classList.toggle("show", active);
    if (statusPollTimer) clearTimeout(statusPollTimer);
    if (active) statusPollTimer = setTimeout(loadStatus, 15000);
    document.getElementById("runsList").innerHTML = runs.length
      ? runs
          .map((r) => {
            const isRunning = r.status === "in_progress" || r.status === "queued";
            const badgeCls = r.conclusion === "success" ? "badge-success" : isRunning ? "badge-warn" : "badge-neutral";
            return `
        <div style="display:flex;justify-content:space-between;align-items:center;padding:10px 12px;border:1px solid var(--border);border-radius:10px;margin-bottom:8px;gap:10px;flex-wrap:wrap;">
          <div>
            <strong>Run #${r.run_number || r.id}</strong> · <span style="font-size:0.8rem;color:var(--muted);">${new Date(r.created_at).toLocaleString()}</span>
            ${isRunning ? '<span style="font-size:0.78rem;color:#b45309;margin-left:8px;">⏳ Running on cloud runners...</span>' : ""}
          </div>
          <div style="display:flex;gap:8px;align-items:center;">
            <span class="badge ${badgeCls}">${esc(r.conclusion || r.status)}</span>
            ${isRunning ? `<button type="button" class="btn btn-outline btn-sm" onclick="cancelRun(${Number(r.id)})">Cancel</button>` : ""}
          </div>
        </div>`;
          })
          .join("")
      : `<p style="color:var(--muted);">No recent runs.</p>`;
  } catch (err) {
    document.getElementById("runsList").innerHTML = `<p style="color:#b91c1c;">${esc(err.message)}</p>`;
  }
}

async function cancelRun(runId) {
  if (!confirm("Cancel this active scrape run?")) return;
  try {
    await apiFetch("/api/cancel", { method: "POST", body: JSON.stringify({ run_id: runId }) });
    loadStatus();
  } catch (err) {
    alert("Cancel failed: " + err.message);
  }
}

async function loadHrJobs() {
  try {
    const data = await apiFetch("/api/jobs");
    hrJobsCache = data.jobs || [];
    document.getElementById("jobsCountBadge").textContent = hrJobsCache.length;
    const hrStrip = document.getElementById("hrMobStatusStrip");
    if (hrStrip) hrStrip.innerHTML = `<span class="strip-dot"></span><span>${hrJobsCache.length} Jobs Ready</span><span class="strip-sep">|</span><span>HR Contacts Synced</span>`;
    document.getElementById("downloadExcelBtn").disabled = hrJobsCache.length === 0;
    document.getElementById("jobsUpdatedAt").textContent = data.updated_at ? `Updated: ${new Date(data.updated_at).toLocaleString()}` : "";
    const cities = [...new Set(hrJobsCache.map((j) => j.location).filter(Boolean))].sort();
    const roles = [...new Set(hrJobsCache.map((j) => j.tech_category).filter(Boolean))].sort();
    document.getElementById("jobCityFilter").innerHTML = `<option value="">All Cities</option>${cities.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join("")}`;
    document.getElementById("jobRoleFilter").innerHTML = `<option value="">All Categories</option>${roles.map((r) => `<option value="${esc(r)}">${esc(r)}</option>`).join("")}`;
    renderHrJobsTable();
  } catch (err) {
    document.getElementById("hrJobsBody").innerHTML = `<tr><td colspan="5">${esc(err.message)}</td></tr>`;
  }
}

let _hrShowAllRows = false;

function renderHrJobsTable() {
  const q = (document.getElementById("jobSearchInput")?.value || "").trim().toLowerCase();
  const city = document.getElementById("jobCityFilter")?.value || "";
  const role = document.getElementById("jobRoleFilter")?.value || "";
  const rows = hrJobsCache.filter((j) => {
    if (city && j.location !== city) return false;
    if (role && j.tech_category !== role) return false;
    if (q && !`${j.title} ${j.company} ${j.hr_name} ${j.hr_email} ${j.required_skills || ""}`.toLowerCase().includes(q)) return false;
    return true;
  });
  const limit = _hrShowAllRows ? rows.length : 150;
  const shown = rows.slice(0, limit);
  const moreRow =
    rows.length > shown.length
      ? `<tr><td colspan="5" style="text-align:center;color:var(--muted);padding:12px;">Showing <strong>${shown.length}</strong> of <strong>${rows.length}</strong> jobs. <button type="button" class="btn btn-outline btn-sm" style="margin-left:8px;" onclick="_hrShowAllRows=true;renderHrJobsTable()">Show All ${rows.length} Jobs</button></td></tr>`
      : "";
  document.getElementById("hrJobsBody").innerHTML = shown.length
    ? shown
        .map(
          (j, i) => `
      <tr>
        <td>${i + 1}</td>
        <td><strong>${esc(j.title)}</strong><div style="font-size:0.78rem;color:var(--muted);">${esc(j.company)} · ${esc(j.tech_category)}</div></td>
        <td>${esc(j.location)}</td>
        <td>
          ${esc(j.hr_name || "—")}
          ${j.hr_email ? `<div style="font-size:0.78rem;color:var(--muted);">${esc(j.hr_email)}</div>` : ""}
          ${j.hr_phone ? `<div style="font-size:0.76rem;color:#0f766e;">📞 ${esc(j.hr_phone)}</div>` : ""}
          ${j.hr_linkedin ? `<div style="font-size:0.74rem;"><a target="_blank" rel="noopener" href="${esc(j.hr_linkedin)}" style="color:#0a558c;">in LinkedIn ↗</a></div>` : ""}
        </td>
        <td style="white-space:nowrap;">
          ${j.apply_url ? `<a target="_blank" rel="noopener" href="${esc(j.apply_url)}">Apply ↗</a>` : ""}
          ${j.prep_url ? ` · <a target="_blank" rel="noopener" href="${esc(j.prep_url)}">Prep PDF</a>` : ""}
        </td>
      </tr>`
        )
        .join("") + moreRow
    : `<tr><td colspan="5" style="color:var(--muted);">No jobs match filters.</td></tr>`;
}

async function downloadExcel() {
  if (!hrJobsCache.length) return;
  const btn = document.getElementById("downloadExcelBtn");
  if (!window.XLSX) {
    if (btn) { btn.disabled = true; btn.textContent = "Loading Excel..."; }
    try {
      await loadScriptOnce("https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js");
    } catch (err) {
      alert("Could not load Excel library: " + err.message);
      if (btn) { btn.disabled = false; btn.textContent = "📥 Download Excel"; }
      return;
    }
    if (btn) { btn.disabled = false; btn.textContent = "📥 Download Excel"; }
  }
  if (!window.XLSX) return;
  const exportRows = hrJobsCache.map((j, i) => ({
    "#": i + 1,
    "Job Title": j.title || "",
    "Company": j.company || "",
    "Location": j.location || "",
    "Category": j.tech_category || "",
    "Portal": j.site || "",
    "Posted": j.date_posted || "",
    "HR Name": j.hr_name || "",
    "HR Email": j.hr_email || "",
    "HR Phone": j.hr_phone || "",
    "HR LinkedIn": j.hr_linkedin || "",
    "Apply URL": j.apply_url || "",
    "Interview Prep PDF": j.prep_url || "",
  }));
  const ws = XLSX.utils.json_to_sheet(exportRows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "ScrapedJobs");
  XLSX.writeFile(wb, `Quantum_Fresher_Jobs_${new Date().toISOString().slice(0, 10)}.xlsx`);
}


