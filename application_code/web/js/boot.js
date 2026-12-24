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
      };
    }
  } catch { /* fallback to defaults */ }
  const projSel = document.getElementById("regProject");
  const yrSel = document.getElementById("regGradYear");
  if (projSel) projSel.innerHTML = portalConfig.projects.map((p) => `<option value="${esc(p)}">${esc(p)}</option>`).join("");
  if (yrSel) yrSel.innerHTML = portalConfig.graduation_years.map((y) => `<option value="${esc(y)}">${esc(y)}</option>`).join("");
}

window.addEventListener("DOMContentLoaded", async () => {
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
    switchPortalTab(role, parts[1]);
  }
});


