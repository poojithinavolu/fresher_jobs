// =========================================================
// LOGIN & ROLE ROUTING
// =========================================================
function setLoginMode(mode) {
  clearAlert("loginError");
  clearAlert("loginSuccess");
  document.getElementById("loginView")?.setAttribute("data-login-role", mode);
  ["Student", "Faculty", "Hr", "Admin"].forEach((r) => {
    const btn = document.getElementById(`tab${r}`);
    if (btn) btn.classList.toggle("active", r.toLowerCase() === mode);
  });
  document.getElementById("studentAuthWrap").classList.toggle("hidden", mode !== "student");
  document.getElementById("facultyLoginForm").classList.toggle("hidden", mode !== "faculty");
  document.getElementById("hrLoginForm").classList.toggle("hidden", mode !== "hr");
  document.getElementById("adminLoginForm").classList.toggle("hidden", mode !== "admin");
}

function setStudentAuthMode(sub) {
  clearAlert("loginError");
  clearAlert("loginSuccess");
  document.getElementById("stuModeLoginBtn").classList.toggle("active", sub === "login");
  document.getElementById("stuModeSignupBtn").classList.toggle("active", sub === "signup");
  document.getElementById("studentLoginForm").classList.toggle("hidden", sub !== "login");
  document.getElementById("studentRegisterForm").classList.toggle("hidden", sub !== "signup");
}

function toggleStuPasscodeFallback() {
  document.getElementById("stuPasscodeFallback").classList.toggle("hidden");
}

async function loginWithSharedStudentPasscode() {
  await loginWithPasscode("student", "stuSharedPasscode");
}

async function loginWithPasscode(expectedRole, inputId) {
  clearAlert("loginError");
  const passcode = (document.getElementById(inputId)?.value || "").trim();
  if (!passcode) return showAlert("loginError", "Please enter the passcode.", true);
  try {
    const data = await fetch("/api/auth", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ expected_role: expectedRole, passcode }),
    }).then((r) => r.json().then((d) => ({ ok: r.ok, d })));
    if (!data.ok || !data.d.ok) throw new Error(data.d.error || "Invalid passcode");
    saveAuthSession(data.d.token || passcode, expectedRole, data.d.admin || data.d.faculty || data.d.student || { name: expectedRole.toUpperCase() });
    enterPortal(expectedRole);
  } catch (err) {
    showAlert("loginError", err.message, true);
  }
}

document.getElementById("studentLoginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  clearAlert("loginError");
  const identifier = document.getElementById("stuLoginIdentifier").value.trim();
  const password = document.getElementById("stuLoginPassword").value;
  if (!identifier || !password) return showAlert("loginError", "Enter email/phone and password.", true);
  try {
    const res = await fetch("/api/auth", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ expected_role: "student", identifier, password }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || "Login failed");
    saveAuthSession(data.token, "student", data.student);
    enterPortal("student");
  } catch (err) {
    showAlert("loginError", err.message, true);
  }
});

document.getElementById("studentRegisterForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  clearAlert("loginError");
  const expType = document.querySelector('input[name="regExpType"]:checked')?.value || "Fresher";
  const payload = {
    name: document.getElementById("regName").value.trim(),
    phone: document.getElementById("regPhone").value.trim(),
    email: document.getElementById("regEmail").value.trim(),
    password: document.getElementById("regPassword").value,
    project: document.getElementById("regProject").value,
    college: document.getElementById("regCollege").value.trim(),
    skills: document.getElementById("regSkills").value.trim(),
    stream: document.getElementById("regStream").value.trim(),
    graduation_year: document.getElementById("regGradYear").value,
    experience_type: expType,
    location: document.getElementById("regLocation").value.trim(),
    trainer: document.getElementById("regTrainer").value.trim(),
    batch: document.getElementById("regBatch")?.value || "",
  };
  try {
    const res = await fetch("/api/student-register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || "Registration failed");
    saveAuthSession(data.token, "student", data.student);
    enterPortal("student");
  } catch (err) {
    showAlert("loginError", err.message, true);
  }
});

document.getElementById("facultyLoginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  clearAlert("loginError");
  const email = document.getElementById("facEmailInput").value.trim();
  const password = document.getElementById("facPasswordInput").value;
  if (!email || !password) return showAlert("loginError", "Enter faculty email and password.", true);
  try {
    const res = await fetch("/api/auth", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ expected_role: "faculty", identifier: email, password }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || "Faculty login failed");
    saveAuthSession(data.token, "faculty", data.faculty);
    enterPortal("faculty");
  } catch (err) {
    showAlert("loginError", err.message, true);
  }
});

document.getElementById("hrLoginForm").addEventListener("submit", (e) => {
  e.preventDefault();
  loginWithPasscode("hr", "hrPasscodeInput");
});

document.getElementById("adminLoginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  clearAlert("loginError");
  const email = (document.getElementById("admEmailInput")?.value || "").trim();
  const password = document.getElementById("admPasswordInput")?.value || "";
  if (!email || !password) {
    return showAlert("loginError", "Enter Admin / Sub-Admin email and password (or use Master Admin Passcode below).", true);
  }
  try {
    const res = await fetch("/api/auth", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ expected_role: "admin", identifier: email, password }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || "Admin login failed");
    saveAuthSession(data.token, "admin", data.admin || { name: "Admin", email, admin_tier: data.admin_tier || "sub" });
    enterPortal("admin");
  } catch (err) {
    showAlert("loginError", err.message, true);
  }
});

function logout(notice = "") {
  if (typeof stopFacultyLivePin === "function") stopFacultyLivePin();
  clearAuthSession();
  window.location.hash = "";
  ["studentView", "facultyView", "hrView", "adminView"].forEach((id) => document.getElementById(id).classList.add("hidden"));
  document.getElementById("loginView").classList.remove("hidden");
  if (notice) showAlert("loginError", notice, true);
}

function enterPortal(role, tabOverride) {
  document.getElementById("loginView").classList.add("hidden");
  ["studentView", "facultyView", "hrView", "adminView"].forEach((id) => document.getElementById(id).classList.add("hidden"));
  document.getElementById(`${role}View`).classList.remove("hidden");

  const defaultTab = { student: "dashboard", faculty: "dashboard", hr: "scraper", admin: "overview" }[role];
  const hashParts = window.location.hash.replace(/^#\/?/, "").split("/");
  const tab = tabOverride || (hashParts[0] === role && hashParts[1] ? hashParts[1] : defaultTab);
  if (tab === "hottopic" && hashParts[2] && typeof openHotTopicDetail === "function") {
    switchPortalTab(role, "hottopic", false);
    openHotTopicDetail(decodeURIComponent(hashParts.slice(2).join("/")), false);
  } else {
    switchPortalTab(role, tab);
  }

  if (role === "student") { pingDailyActivity(); initStudentPortal(); }
  if (role === "faculty") { pingDailyActivity(); initFacultyPortal(); }
  if (role === "hr") initHrPortal();
  if (role === "admin") initAdminPortal();
}

function closeMobMore() {
  document.querySelectorAll(".mob-more-sheet").forEach((el) => el.classList.add("hidden"));
}

function toggleMobMore(role, ev) {
  if (ev) ev.stopPropagation();
  const id = role === "admin" ? "admMobMoreMenu" : "stuMobMoreMenu";
  const el = document.getElementById(id);
  if (!el) return;
  const wasHidden = el.classList.contains("hidden");
  closeMobMore();
  if (wasHidden) el.classList.remove("hidden");
}

document.addEventListener("click", (ev) => {
  if (!ev.target.closest?.(".mob-more-sheet") && !ev.target.closest?.("#stuMobMoreBtn") && !ev.target.closest?.("#admMobMoreBtn")) {
    closeMobMore();
  }
});

function switchPortalTab(role, tab, setHash = true) {
  closeMobMore();
  const prefix = { student: "stu", faculty: "fac", hr: "hr", admin: "adm" }[role];
  document.querySelectorAll(`[data-${prefix}-tab]`).forEach((btn) => {
    btn.classList.toggle("active", btn.getAttribute(`data-${prefix}-tab`) === tab);
  });
  document.querySelectorAll(`[data-mob-${prefix}-tab]`).forEach((btn) => {
    btn.classList.toggle("active", btn.getAttribute(`data-mob-${prefix}-tab`) === tab);
  });
  if (role === "student") {
    document.getElementById("stuMobMoreBtn")?.classList.toggle("active", ["jobtests", "feedback", "profile"].includes(tab));
  }
  if (role === "admin") {
    document.getElementById("admMobMoreBtn")?.classList.toggle("active", ["usage", "proofs", "feedback", "admins", "settings"].includes(tab));
  }
  document.querySelectorAll(`#${role}View section[id^="${prefix}-tab-"]`).forEach((sec) => {
    sec.classList.toggle("hidden", sec.id !== `${prefix}-tab-${tab}`);
  });
  if (setHash) window.location.hash = `#/${role}/${tab}`;
  if (window.innerWidth <= 900) window.scrollTo({ top: 0, behavior: "smooth" });

  const titles = {
    student: { dashboard: "Student Dashboard", jobs: "Verified Job Board", assessments: "Topic Tests (Course → Subtopic)", jobtests: "Job-Specific Assessments", applications: "Scores & Job Applications", feedback: "Anonymous Weekly Feedback", profile: "My Profile", hottopic: "Hot Topic Breakdown" },
    faculty: { dashboard: "Faculty Dashboard", attendance: "Mark Batch Attendance", topics: "Topics & Auto-Assessment", results: "Student Marks & Weak Topics", feedback: "Anonymous Batch Feedback", hottopic: "Hot Topic Breakdown" },
    hr: { scraper: "Run Job Scraper", runs: "Recent Scrape Runs", jobs: "Scraped Jobs & HR Contacts" },
    admin: { overview: "Admin Overview", topics: "Donors & Subject Topics", batches: "Batches & Student Upload", faculty: "Faculty Directory", usage: "Daily Usage Tracker & Alerts", proofs: "CSR Daily Batch Photo Proofs", feedback: "Weekly Feedback Analytics", admins: "Admin Accounts (1 Master + 2 Sub)", settings: "Portal Settings" },
  };
  const topEl = document.getElementById(`${prefix}TopTitle`);
  if (topEl && titles[role]?.[tab]) topEl.textContent = titles[role][tab];

  if (role === "student" && tab === "applications") loadStudentApplications();
  if (role === "student" && tab === "jobtests") { loadStudentApplications(); if (typeof renderAvailableJobTests === "function") renderAvailableJobTests(); }
  if (role === "student" && tab === "feedback" && typeof loadStudentFeedbackStatus === "function") loadStudentFeedbackStatus();
  if (role === "faculty" && tab === "results") loadFacultyResults();
  if (role === "faculty" && tab === "feedback" && typeof loadFacultyFeedback === "function") loadFacultyFeedback();
  if (role === "admin" && tab === "admins" && typeof loadAdminUsers === "function") loadAdminUsers();
  if (role === "admin" && tab === "usage" && typeof loadAdminUsage === "function") { loadAdminUsage(); loadAdminInactive(); }
  if (role === "admin" && tab === "proofs" && typeof loadAdminClassPhotos === "function") loadAdminClassPhotos();
  if (role === "admin" && tab === "feedback" && typeof loadAdminFeedback === "function") loadAdminFeedback();
}


