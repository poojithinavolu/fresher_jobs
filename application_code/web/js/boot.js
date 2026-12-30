// =========================================================
// BOOTSTRAP
// =========================================================
async function loadStudentConfig() {
  try {
    const res = await fetch("/api/student-config");
    const data = await res.json();
    if (data.ok) {
      portalConfig = {
        projects: data.projects || portalConfig.projects,
        graduation_years: data.graduation_years || portalConfig.graduation_years,
        experience_types: data.experience_types || portalConfig.experience_types,
        batches: data.batches || [],
      };
    }
  } catch { /* fallback to defaults */ }
  const projSel = document.getElementById("regProject");
  const yrSel = document.getElementById("regGradYear");
  const batSel = document.getElementById("regBatch");
  if (projSel) projSel.innerHTML = portalConfig.projects.map((p) => `<option value="${esc(p)}">${esc(p)}</option>`).join("");
  if (yrSel) yrSel.innerHTML = portalConfig.graduation_years.map((y) => `<option value="${esc(y)}">${esc(y)}</option>`).join("");
  if (batSel) {
    const bats = portalConfig.batches || [];
    batSel.innerHTML = `<option value="">-- Select Your Batch (Optional) --</option>` + bats.map((b) => `<option value="${esc(b.name)}" data-donor="${esc(b.donor || "")}" data-trainer="${esc(b.faculty_name || "")}">${esc(b.name)}${b.faculty_name ? ` — ${esc(b.faculty_name)}` : ""}</option>`).join("");
  }
}

function syncRegBatchMeta() {
  const batSel = document.getElementById("regBatch");
  const opt = batSel?.selectedOptions?.[0];
  if (!opt || !opt.value) return;
  const donor = opt.getAttribute("data-donor") || "";
  const trainer = opt.getAttribute("data-trainer") || "";
  const projSel = document.getElementById("regProject");
  const trInput = document.getElementById("regTrainer");
  if (projSel && donor) {
    const matchOpt = [...projSel.options].find((o) => o.value.toLowerCase() === donor.toLowerCase());
    if (matchOpt) projSel.value = matchOpt.value;
    else {
      const added = document.createElement("option");
      added.value = donor;
      added.textContent = donor;
      projSel.appendChild(added);
      projSel.value = donor;
    }
  }
  if (trInput && trainer) trInput.value = trainer;
}

function bindFormLabels() {
  document.querySelectorAll(".field").forEach((field) => {
    const lbl = field.querySelector("label:not([for])");
    if (!lbl) return;
    const ctrl = field.querySelector("input[id], select[id], textarea[id]");
    if (ctrl && ctrl.id) lbl.setAttribute("for", ctrl.id);
  });
}

window.addEventListener("DOMContentLoaded", async () => {
  bindFormLabels();
  await loadStudentConfig();
  const token = getToken();
  const role = getRole();
  if (token && role && ["student", "faculty", "hr", "admin"].includes(role)) {
    enterPortal(role);
  }
});

window.addEventListener("hashchange", () => {
  const role = getRole();
  if (!getToken() || !role) return;
  const parts = window.location.hash.replace(/^#\/?/, "").split("/");
  if (parts[0] === role && parts[1]) {
    if (parts[1] === "hottopic" && parts[2] && typeof openHotTopicDetail === "function") {
      openHotTopicDetail(decodeURIComponent(parts.slice(2).join("/")), false);
    } else {
      switchPortalTab(role, parts[1], false);
    }
  }
});


