import { base64UrlEncode, sha256Hex, DEFAULT_ADMIN_PASSCODE, DEFAULT_FACULTY_PASSCODE } from "./config.js";

async function signRoleToken(prefix, email, env) {
  const secret = (env.HR_PASSCODE || env.GITHUB_PAT || "quantum-secret").trim();
  const exp = Date.now() + 30 * 24 * 60 * 60 * 1000;
  const payload = `${email.toLowerCase()}|${exp}`;
  const sig = await sha256Hex(`${prefix}|${payload}|${secret}`);
  return `${prefix}.${base64UrlEncode(payload)}.${sig}`;
}

async function verifyRoleToken(prefix, token, env) {
  if (!token || !token.startsWith(`${prefix}.`)) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const bin = atob(parts[1].replace(/-/g, "+").replace(/_/g, "/"));
    const [email, expStr] = bin.split("|");
    const exp = Number(expStr);
    if (!email || !exp || Date.now() > exp) return null;
    const secret = (env.HR_PASSCODE || env.GITHUB_PAT || "quantum-secret").trim();
    // Backward-compatible signature check for stu. tokens signed without prefix
    const expectedSig = await sha256Hex(`${prefix}|${email}|${exp}|${secret}`);
    if (parts[2] === expectedSig) return email;
    if (prefix === "stu") {
      const legacySig = await sha256Hex(`${email}|${exp}|${secret}`);
      if (parts[2] === legacySig) return email;
    }
    return null;
  } catch {
    return null;
  }
}

async function signStudentToken(email, env) {
  return signRoleToken("stu", email, env);
}

async function verifyStudentToken(token, env) {
  return verifyRoleToken("stu", token, env);
}

async function resolveAuth(request, env, bodyPasscode = "") {
  const provided = (
    request.headers.get("X-Portal-Passcode") ||
    request.headers.get("X-HR-Passcode") ||
    bodyPasscode ||
    ""
  ).trim();
  if (!provided) return { role: null, email: null };

  const hrPass = (env.HR_PASSCODE || "").trim();
  const studentPass = (env.STUDENT_PASSCODE || "").trim();
  const adminPass = (env.ADMIN_PASSCODE || DEFAULT_ADMIN_PASSCODE).trim();
  const facultyPass = (env.FACULTY_PASSCODE || DEFAULT_FACULTY_PASSCODE).trim();

  if (hrPass && provided === hrPass) return { role: "hr", email: "hr@quantumlearnings.in" };
  if (adminPass && provided === adminPass) return { role: "admin", admin_tier: "master", email: "admin@quantumlearnings.in" };
  if (facultyPass && provided === facultyPass) return { role: "faculty", email: "faculty@quantumlearnings.in" };
  if (studentPass && provided === studentPass) return { role: "student", email: null };

  const stuEmail = await verifyRoleToken("stu", provided, env);
  if (stuEmail) return { role: "student", email: stuEmail };

  const facEmail = await verifyRoleToken("fac", provided, env);
  if (facEmail) return { role: "faculty", email: facEmail };

  const admEmail = await verifyRoleToken("adm", provided, env);
  if (admEmail) return { role: "admin", admin_tier: "master", email: admEmail };

  const subAdmEmail = await verifyRoleToken("sad", provided, env);
  if (subAdmEmail) return { role: "admin", admin_tier: "sub", email: subAdmEmail };

  return { role: null, email: null };
}

async function resolveRole(request, env, bodyPasscode = "") {
  const auth = await resolveAuth(request, env, bodyPasscode);
  return auth.role;
}

function githubHeaders(env) {
  return {
    Authorization: `Bearer ${env.GITHUB_PAT}`,
    Accept: "application/vnd.github+json",
    "User-Agent": "QuantumLearnings-HR-Portal/1.0",
    "X-GitHub-Api-Version": "2022-11-28",
    "Content-Type": "application/json",
  };
}



export {
  signRoleToken,
  verifyRoleToken,
  signStudentToken,
  verifyStudentToken,
  resolveAuth,
  resolveRole,
  githubHeaders,
};
