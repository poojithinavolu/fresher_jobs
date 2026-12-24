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
    .replace(/"/g, "&quot;");
}

function getToken() { return sessionStorage.getItem(STORAGE_PASS_KEY) || ""; }
function getRole() { return sessionStorage.getItem(STORAGE_ROLE_KEY) || ""; }
function getUser() {
  try { return JSON.parse(sessionStorage.getItem(STORAGE_USER_KEY) || "null"); } catch { return null; }
}

async function apiFetch(path, opts = {}) {
  const headers = { ...(opts.headers || {}), "X-Portal-Passcode": getToken() };
  if (opts.body && !headers["Content-Type"]) headers["Content-Type"] = "application/json";
  const res = await fetch(path, { ...opts, headers });
  const data = await res.json().catch(() => ({}));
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


