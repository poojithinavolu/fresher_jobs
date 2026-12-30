const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, X-HR-Passcode, X-Portal-Passcode",
};

const SEVENTY_TWO_HOURS_MS = 72 * 60 * 60 * 1000;
const DEFAULT_STUDENT_SHEET_ID = "1TT9getlFeLyieEC2Adp4-6TgJuJRb3KrYgthP9jFdas";
const DEFAULT_QUESTION_BANK_SHEET_ID = "1vorhN7QsDVYRjDGTO95IGXgNuxc3eCweUj7xBQRe60g";
const DEFAULT_WEBAPP_URL = "https://script.google.com/macros/s/AKfycbxMV4GSmfmpMNpW-k1ogJkmufVy-hGy1eDCM7EsU7rcy-o2TU_0H2d_vSfONZeithCx3Q/exec";
const DEFAULT_PROOF_FOLDER_ID = "1qBpngxIRDA-hOL2i6QVIBiBRSHe_l7dP";
const DEFAULT_ADMIN_PASSCODE = "QuantumAdmin@2026";
const DEFAULT_FACULTY_PASSCODE = "QuantumFaculty@2026";
const DEFAULT_CONFIG = {
  projects: ["BNP Paribas", "ITC Infotech", "Nasscom FSP", "Adobe", "Principal Global"],
  graduation_years: ["2024", "2025", "2026", "2027"],
  experience_types: ["Fresher", "Experienced"],
};

const SHEET_TABS = {
  batches: {
    title: "Batches",
    headers: ["Batch ID", "Batch Name", "Donor", "Faculty Email", "Faculty Name", "Start Date", "Status", "Created At"],
  },
  faculty: {
    title: "Faculty",
    headers: ["Faculty ID", "Name", "Email", "Password Hash", "Phone", "Subjects", "Donors", "Status", "Created At"],
  },
  topics: {
    title: "Topics",
    headers: ["Topic ID", "Subject", "Topic Name", "Donor", "Batch", "Faculty Email", "Faculty Name", "Status", "Covered At", "Assessment ID", "Created At"],
  },
  attendance: {
    title: "Attendance",
    headers: ["Date", "Batch", "Donor", "Faculty Email", "Student Email", "Student Name", "Status", "Marked At"],
  },
  assessments: {
    title: "Assessments",
    headers: ["Assessment ID", "Topic ID", "Subject", "Topic Name", "Donor", "Batch", "Faculty Email", "Faculty Name", "Title", "Questions JSON", "Created At", "Status"],
  },
  results: {
    title: "AssessmentResults",
    headers: ["Submitted At", "Assessment ID", "Assessment Type", "Title", "Topic / Company", "Student Email", "Student Name", "Batch", "Donor", "Score", "Total", "Percentage", "Status"],
  },
  applications: {
    title: "StudentApplications",
    headers: ["Applied At", "Student Email", "Student Name", "Batch", "Donor", "Job Title", "Company", "Apply URL", "Proof URL", "Assessment Score", "Status"],
  },
  batchGeofences: {
    title: "BatchGeofences",
    headers: ["Batch Name", "Donor", "Enabled", "Location Label", "Latitude", "Longitude", "Radius (m)", "Class Start (IST)", "Class End (IST)", "Window (min)", "Active Days", "Google Sheet Link", "Updated At"],
  },
  geoAttendance: {
    title: "GeoAttendance",
    headers: ["Date (IST)", "Batch", "Donor", "Email", "Name", "Role", "Check-In (IST)", "In Dist (m)", "Check-Out (IST)", "Out Dist (m)", "Status", "Source", "Updated At"],
  },
};

const MAX_GPS_ACCURACY_M = 120;
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DEFAULT_ACTIVE_DAYS = "Mon,Tue,Wed,Thu,Fri,Sat";

function getIstParts(nowMs = Date.now()) {
  const ist = new Date(nowMs + 5.5 * 3600 * 1000);
  return {
    dateStr: ist.toISOString().slice(0, 10),
    timeStr: ist.toISOString().slice(11, 16),
    fullStr: ist.toISOString().replace("T", " ").slice(0, 19) + " IST",
    dayName: DAY_NAMES[ist.getUTCDay()],
    minutesNow: ist.getUTCHours() * 60 + ist.getUTCMinutes(),
  };
}

function getIstWeekKey(nowMs = Date.now()) {
  const ist = new Date(nowMs + 5.5 * 3600 * 1000);
  const d = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil((((d - yearStart) / 86400000) + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
}

function summarizeFeedbackRows(rows) {
  if (!rows || !rows.length) {
    return { count: 0, averages: null, suggestions: [] };
  }
  const n = rows.length;
  const avg = (k) => Math.round((rows.reduce((s, r) => s + Number(r[k] || 0), 0) / n) * 10) / 10;
  const theoryPct = Math.round(rows.reduce((s, r) => s + Number(r.q_theory_pct ?? 50), 0) / n);
  return {
    count: n,
    averages: {
      concepts: avg("q_concepts"),
      explanation: avg("q_explanation"),
      practicals: avg("q_practicals"),
      doubts: avg("q_doubts"),
      theory_pct: theoryPct,
      practical_pct: 100 - theoryPct,
      interview_qns: avg("q_interview_qns"),
      on_time: avg("q_on_time"),
      overall: Math.round(((avg("q_concepts") + avg("q_explanation") + avg("q_practicals") + avg("q_doubts") + avg("q_interview_qns") + avg("q_on_time")) / 6) * 10) / 10,
    },
    suggestions: rows
      .map((r) => ({ week_key: r.week_key, batch_name: r.batch_name, text: String(r.suggestions || "").trim(), submitted_at: r.submitted_at }))
      .filter((x) => x.text.length > 0),
  };
}

function parseHhMm(str, fallbackMin) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(str || "").trim());
  if (!m) return fallbackMin;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return fallbackMin;
  return h * 60 + min;
}

function formatMinHhMm(totalMin) {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.round(totalMin)));
  const h = String(Math.floor(clamped / 60)).padStart(2, "0");
  const m = String(clamped % 60).padStart(2, "0");
  return `${h}:${m}`;
}

function haversineMeters(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return Math.round(2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

function computeGeoWindow(cfg, ist = getIstParts()) {
  const startMin = parseHhMm(cfg.class_start_time, 10 * 60);
  const endMin = parseHhMm(cfg.class_end_time, 17 * 60);
  const winMin = Math.max(10, Math.min(180, Number(cfg.window_min) || 60));
  const checkInStart = startMin;
  const checkInEnd = Math.min(startMin + winMin, endMin);
  const checkOutStart = Math.max(endMin - winMin, startMin);
  const checkOutEnd = endMin;

  const activeDaysArr = String(cfg.active_days || DEFAULT_ACTIVE_DAYS)
    .split(",")
    .map((d) => d.trim().slice(0, 3))
    .filter(Boolean);
  const isDayActive = activeDaysArr.some((d) => d.toLowerCase() === ist.dayName.toLowerCase());

  let state = "disabled";
  if (Number(cfg.geo_enabled) === 1 && cfg.lat !== null && cfg.lng !== null && cfg.lat !== undefined && cfg.lng !== undefined) {
    if (!isDayActive) {
      state = "offday";
    } else if (ist.minutesNow < checkInStart) {
      state = "before";
    } else if (ist.minutesNow <= checkInEnd && ist.minutesNow >= checkOutStart) {
      state = "overlap";
    } else if (ist.minutesNow <= checkInEnd) {
      state = "checkin";
    } else if (ist.minutesNow < checkOutStart) {
      state = "midday";
    } else if (ist.minutesNow <= checkOutEnd) {
      state = "checkout";
    } else {
      state = "closed";
    }
  }

  return {
    state,
    is_day_active: isDayActive,
    active_days: activeDaysArr,
    checkin_window: `${formatMinHhMm(checkInStart)}–${formatMinHhMm(checkInEnd)}`,
    checkout_window: `${formatMinHhMm(checkOutStart)}–${formatMinHhMm(checkOutEnd)}`,
    checkInStart,
    checkInEnd,
    checkOutStart,
    checkOutEnd,
  };
}

function computeGeoStatus(checkInAt, checkOutAt) {
  if (checkInAt && checkOutAt) return "Present";
  if (checkInAt || checkOutAt) return "Half Day";
  return "Absent";
}

function normalizeGeoConfigRow(r, batchFallback = null) {
  if (!r && !batchFallback) return null;
  const lat = r?.lat !== null && r?.lat !== undefined && r?.lat !== "" ? Number(r.lat) : null;
  const lng = r?.lng !== null && r?.lng !== undefined && r?.lng !== "" ? Number(r.lng) : null;
  return {
    batch_name: r?.batch_name ?? batchFallback?.name ?? "",
    batch_id: r?.batch_id ?? batchFallback?.id ?? "",
    donor: r?.donor ?? batchFallback?.donor ?? "",
    geo_enabled: Number(r?.geo_enabled || 0) === 1,
    location_label: r?.location_label || "",
    lat: Number.isFinite(lat) ? lat : null,
    lng: Number.isFinite(lng) ? lng : null,
    radius_m: Number(r?.radius_m || 150),
    class_start_time: r?.class_start_time || "10:00",
    class_end_time: r?.class_end_time || "17:00",
    window_min: Number(r?.window_min || 60),
    active_days: r?.active_days || DEFAULT_ACTIVE_DAYS,
    sheet_url: r?.sheet_url || "",
    require_pin: Number(r?.require_pin || 0) === 1,
    updated_at: r?.updated_at || "",
  };
}

function generateRandomSecretHex(bytes = 16) {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return Array.from(arr, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function computeClassroomPin(batchName, pinSecret, nowMs = Date.now(), bucketOffset = 0) {
  const bucket = Math.floor(nowMs / 60000) + bucketOffset;
  const input = `${String(batchName || "").trim().toLowerCase()}|${String(pinSecret || "")}|${bucket}`;
  const hashHex = await sha256Hex(input);
  const num = parseInt(hashHex.slice(0, 8), 16) % 1000000;
  return String(num).padStart(6, "0");
}

async function verifyClassroomPin(batchName, pinSecret, providedPin, nowMs = Date.now()) {
  const clean = String(providedPin || "").replace(/\D/g, "");
  if (clean.length !== 6 || !pinSecret) return false;
  const cur = await computeClassroomPin(batchName, pinSecret, nowMs, 0);
  if (clean === cur) return true;
  const prev = await computeClassroomPin(batchName, pinSecret, nowMs, -1);
  return clean === prev;
}

const ALLOWED_MAPS_HOSTS = [
  "maps.app.goo.gl",
  "goo.gl",
  "google.com",
  "www.google.com",
  "maps.google.com",
  "google.co.in",
  "www.google.co.in",
];

function isAllowedGoogleMapsHost(hostname) {
  const h = String(hostname || "").toLowerCase();
  return ALLOWED_MAPS_HOSTS.some((a) => h === a || h.endsWith(`.${a}`));
}

function extractCoordsFromMapsText(text) {
  const s = String(text || "");
  const patterns = [
    /@(-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)/,
    /[?&](?:q|query|ll|center)=(-?\d{1,2}\.\d+)(?:,|%2C)(-?\d{1,3}\.\d+)/i,
    /!3d(-?\d{1,2}\.\d+)!4d(-?\d{1,3}\.\d+)/,
    /center=(-?\d{1,2}\.\d+)(?:,|%2C)(-?\d{1,3}\.\d+)/i,
    /\/place\/(-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)/,
    /(-?\d{1,2}\.\d{4,})\s*,\s*(-?\d{1,3}\.\d{4,})/,
  ];
  for (const re of patterns) {
    const m = s.match(re);
    if (m) {
      const lat = Number(m[1]);
      const lng = Number(m[2]);
      if (Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
        return { lat, lng };
      }
    }
  }
  return null;
}

function colIndexToLetter(zeroIdx) {
  let s = "";
  let n = zeroIdx + 1;
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}


function istNowStr() {
  return new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().replace("T", " ").slice(0, 19) + " IST";
}

function makeId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...CORS_HEADERS },
  });
}

function getRepoConfig(env) {
  return {
    owner: env.GITHUB_OWNER || "poojithinavolu",
    repo: env.GITHUB_REPO || "fresher_jobs",
    workflow: env.WORKFLOW_FILE || "fresher-job-scraper.yml",
  };
}

function base64UrlEncode(input) {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : new Uint8Array(input);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function normalizePhone(raw) {
  const digits = String(raw || "").replace(/\D/g, "");
  return digits.length >= 10 ? digits.slice(-10) : digits;
}


function shuffleArray(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function parseRepoMcqRows(rows) {
  const letterMap = { A: 0, B: 1, C: 2, D: 3, "0": 0, "1": 1, "2": 2, "3": 3 };
  const out = [];
  for (const r of rows) {
    const q = String(r[0] || "").trim();
    const opts = [r[1], r[2], r[3], r[4]].map((x) => String(x || "").trim());
    const ansRaw = String(r[5] || "").trim().toUpperCase();
    let ansIdx = letterMap[ansRaw];
    if (ansIdx === undefined) {
      const m = ansRaw.match(/^(?:OPTION\s*)?([A-D])(?:\b|[\s):.-])/);
      if (m) ansIdx = letterMap[m[1]];
    }
    if (ansIdx === undefined) {
      ansIdx = opts.findIndex((o) => o.toLowerCase() === ansRaw.toLowerCase());
    }
    if (q && opts.every((o) => o.length > 0) && [0, 1, 2, 3].includes(ansIdx)) {
      out.push({
        q,
        options: opts,
        answer: ansIdx,
        explanation: String(r[6] || "").trim(),
      });
    }
  }
  return out;
}


function parseJobTimestampMs(job) {
  const raw = job.uploaded_at || job.date_posted || "";
  if (!raw) return 0;
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const ms = Date.parse(`${raw}T23:59:59+05:30`);
    return Number.isNaN(ms) ? 0 : ms;
  }
  const ms = Date.parse(raw);
  return Number.isNaN(ms) ? 0 : ms;
}

const FUNNEL_STAGE_RANKS = {
  Viewed: 1,
  "Prep Opened": 2,
  "Assessment Taken": 3,
  Applied: 4,
  Shortlisted: 5,
  Interview: 6,
  Offered: 7,
  Rejected: 0,
};

const SKILL_TOKEN_ALIASES = {
  js: "javascript",
  ts: "typescript",
  py: "python",
  node: "node.js",
  nodejs: "node.js",
  react: "react",
  reactjs: "react",
  "react.js": "react",
  postgres: "postgresql",
  mssql: "sql server",
  powerbi: "power bi",
  "ms power bi": "power bi",
  "ms excel": "excel",
  "advanced excel": "excel",
  "amazon web services": "aws",
  "microsoft azure": "azure",
  "google cloud": "gcp",
  ml: "machine learning",
  ai: "ai / genai",
  genai: "ai / genai",
  "generative ai": "ai / genai",
  "artificial intelligence": "ai / genai",
  dsa: "data structures",
  cpp: "c++",
  html5: "html",
  css3: "css",
  k8s: "kubernetes",
  github: "git",
  "rest api": "rest apis",
  restful: "rest apis",
  sklearn: "scikit-learn",
  mongo: "mongodb",
  "core java": "java",
  springboot: "spring boot",
};

function tokenizeSkills(raw) {
  const stop = new Set(["and", "or", "with", "in", "of", "for", "to", "a", "an", "the", "good", "strong", "knowledge", "experience", "basic", "skills", "tools", "etc", "n/a", "none", "-", "fresher"]);
  // Preserve well-known slash tokens so PL/SQL, CI/CD, HTML/CSS, UI/UX aren't split into fragments like "PL"
  const protectedRaw = String(raw || "").replace(/\b(pl|ci|cd|ui|ux|tcp|html|css|i)\s*\/\s*(sql|cd|ux|ui|ip|css|js|o)\b/gi, (m, a, b) => `${a}__SL__${b}`);
  const out = new Map();
  for (const part of protectedRaw.split(/[,;|/•\n]+/)) {
    const cleaned = part.replace(/__SL__/g, "/").trim().replace(/^[•\-–*\s]+|[.\s]+$/g, "");
    if (!cleaned || cleaned.length > 40) continue;
    const low = cleaned.toLowerCase();
    if (stop.has(low) || (cleaned.length < 2 && low !== "c")) continue;
    const key = SKILL_TOKEN_ALIASES[low] || low;
    if (!out.has(key)) out.set(key, cleaned);
  }
  return out;
}

function makeJobKey(applyUrl, title, company) {
  const u = String(applyUrl || "").trim().toLowerCase().replace(/\/+$/, "");
  if (u) return u.slice(0, 180);
  return `${String(company || "").trim().toLowerCase()}|${String(title || "").trim().toLowerCase()}`.slice(0, 180);
}

function computeJobMatch(student, job) {
  if (!student) return { match_score: null, matched_skills: [], missing_skills: [], location_match: false };
  const stuSkills = tokenizeSkills(`${student.skills || ""}, ${student.stream || ""}`);
  const stuLoc = String(student.location || "").trim().toLowerCase();
  const jobLoc = String(job.location || "").trim().toLowerCase();
  const jobSkills = tokenizeSkills(job.required_skills || job.tech_category || "");
  const jobHay = `${job.title || ""} ${job.tech_category || ""} ${job.required_skills || ""}`.toLowerCase();

  const matched = [];
  const missing = [];
  for (const [k, label] of jobSkills.entries()) {
    let hit = stuSkills.has(k);
    if (!hit && k.length >= 3) {
      for (const sk of stuSkills.keys()) {
        if (sk.length >= 3 && (sk.includes(k) || k.includes(sk))) {
          hit = true;
          break;
        }
      }
    }
    if (hit) matched.push(label);
    else missing.push(label);
  }

  // Also check if any student skill appears in the job title/category when jobSkills is sparse
  if (!matched.length && jobSkills.size <= 2) {
    for (const [sk, label] of stuSkills.entries()) {
      if (sk.length >= 3 && jobHay.includes(sk)) matched.push(label);
    }
  }

  const totalSkills = Math.max(1, jobSkills.size);
  const skillRatio = jobSkills.size > 0
    ? Math.min(1, matched.length / totalSkills)
    : (matched.length > 0 ? 0.65 : 0.35);

  const isRemote = /remote|wfh|work from home|pan india|anywhere/.test(jobLoc);
  const locTokens = stuLoc.split(/[,;/\s]+/).filter((t) => t.length >= 3);
  const locationMatch = isRemote || (locTokens.length > 0 && locTokens.some((t) => jobLoc.includes(t)));

  const score = Math.round(skillRatio * 80 + (locationMatch ? 20 : 0));
  return {
    match_score: Math.max(5, Math.min(100, stuSkills.size > 0 || locTokens.length > 0 ? score : 0)),
    matched_skills: matched.slice(0, 6),
    missing_skills: missing.slice(0, 4),
    location_match: locationMatch,
  };
}



function istDateOffsetStr(daysAgo = 0, baseDateStr = getIstParts().dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(baseDateStr || "").trim());
  const baseMs = m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : Date.now() + 5.5 * 3600 * 1000;
  return new Date(baseMs - Number(daysAgo || 0) * 86400000).toISOString().slice(0, 10);
}

function istDateDiffDays(dateStr, todayStr = getIstParts().dateStr) {
  const dm = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(dateStr || "").trim());
  const tm = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(todayStr || "").trim());
  if (!dm || !tm) return null;
  const dMs = Date.UTC(Number(dm[1]), Number(dm[2]) - 1, Number(dm[3]));
  const tMs = Date.UTC(Number(tm[1]), Number(tm[2]) - 1, Number(tm[3]));
  return Math.round((tMs - dMs) / 86400000);
}

function normalizeCityLabel(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  const low = s.toLowerCase();
  if (/^(n\/a|na|none|null|unknown|-+)$/.test(low)) return "";
  if (/bengaluru|bangalore|\bblore\b|\bka,\s*india\b/.test(low)) return "Bengaluru";
  if (/hyderabad|secunderabad|\bts,\s*india\b/.test(low)) return "Hyderabad";
  if (/\bpune\b|hinjewadi|pimpri|chinchwad/.test(low)) return "Pune";
  if (/mumbai|navi mumbai|thane/.test(low)) return "Mumbai";
  if (/chennai|\btn,\s*india\b/.test(low)) return "Chennai";
  if (/delhi|noida|gurgaon|gurugram|\bncr\b|faridabad|ghaziabad/.test(low)) return "Delhi NCR";
  if (/kolkata/.test(low)) return "Kolkata";
  if (/ahmedabad/.test(low)) return "Ahmedabad";
  if (/jaipur/.test(low)) return "Jaipur";
  if (/kochi|cochin/.test(low)) return "Kochi";
  if (/remote|work from home|\bwfh\b|pan india|anywhere/.test(low)) return "Remote";
  const seg = s.split(",")[0].trim();
  if (!seg) return "";
  return seg
    .split(/\s+/)
    .map((w) => (w.length <= 2 ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()))
    .join(" ");
}

export {
  CORS_HEADERS,
  SEVENTY_TWO_HOURS_MS,
  DEFAULT_STUDENT_SHEET_ID,
  DEFAULT_QUESTION_BANK_SHEET_ID,
  DEFAULT_WEBAPP_URL,
  DEFAULT_PROOF_FOLDER_ID,
  DEFAULT_ADMIN_PASSCODE,
  DEFAULT_FACULTY_PASSCODE,
  DEFAULT_CONFIG,
  SHEET_TABS,
  MAX_GPS_ACCURACY_M,
  DAY_NAMES,
  DEFAULT_ACTIVE_DAYS,
  ALLOWED_MAPS_HOSTS,
  getIstParts,
  getIstWeekKey,
  summarizeFeedbackRows,
  parseHhMm,
  formatMinHhMm,
  haversineMeters,
  computeGeoWindow,
  computeGeoStatus,
  normalizeGeoConfigRow,
  generateRandomSecretHex,
  computeClassroomPin,
  verifyClassroomPin,
  isAllowedGoogleMapsHost,
  extractCoordsFromMapsText,
  colIndexToLetter,
  istNowStr,
  makeId,
  jsonResponse,
  getRepoConfig,
  base64UrlEncode,
  sha256Hex,
  normalizePhone,
  shuffleArray,
  parseRepoMcqRows,
  parseJobTimestampMs,
  FUNNEL_STAGE_RANKS,
  makeJobKey,
  computeJobMatch,
  istDateOffsetStr,
  istDateDiffDays,
  normalizeCityLabel,
};
