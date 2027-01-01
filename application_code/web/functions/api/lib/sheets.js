import { DEFAULT_QUESTION_BANK_SHEET_ID, base64UrlEncode, colIndexToLetter, shuffleArray, parseRepoMcqRows } from "./config.js";
import { githubHeaders } from "./auth.js";
import { callLlmWithRouting } from "./class_notes.js";

async function sheetsUpsertRow(sheetId, tabDef, keyCols, keyValues, newRow, accessToken) {
  await ensureSheetTab(sheetId, tabDef, accessToken);
  const lastCol = colIndexToLetter(Math.max(tabDef.headers.length, newRow.length) - 1);
  const existingRows = await sheetsGetValues(sheetId, `${tabDef.title}!A2:${lastCol}`, accessToken);
  const normKeys = keyValues.map((v) => String(v ?? "").trim().toLowerCase());
  const matchIdx = existingRows.findIndex((r) =>
    keyCols.every((colIdx, ki) => String(r[colIdx] ?? "").trim().toLowerCase() === normKeys[ki])
  );
  if (matchIdx !== -1) {
    const rowNum = matchIdx + 2;
    await sheetsUpdateValues(sheetId, `${tabDef.title}!A${rowNum}:${lastCol}${rowNum}`, [newRow], accessToken);
    return { updated: true, rowNum };
  }
  await sheetsAppendRow(sheetId, `${tabDef.title}!A:${lastCol}`, newRow, accessToken);
  return { inserted: true };
}


let _googleTokenCache = { email: "", token: "", expiresAt: 0 };
let _googleTokenPromise = null;
const _ensuredTabsCache = new Set();

async function getGoogleAccessToken(env) {
  if (!env.GOOGLE_SERVICE_ACCOUNT_JSON) {
    throw new Error("GOOGLE_SERVICE_ACCOUNT_JSON secret is not configured");
  }
  const sa = JSON.parse(env.GOOGLE_SERVICE_ACCOUNT_JSON);
  const now = Math.floor(Date.now() / 1000);
  if (
    _googleTokenCache.token &&
    _googleTokenCache.email === sa.client_email &&
    now < _googleTokenCache.expiresAt - 300
  ) {
    return _googleTokenCache.token;
  }
  if (_googleTokenPromise) {
    return await _googleTokenPromise;
  }
  _googleTokenPromise = (async () => {
    try {
      const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
      const claim = base64UrlEncode(
        JSON.stringify({
          iss: sa.client_email,
          scope: "https://www.googleapis.com/auth/spreadsheets",
          aud: "https://oauth2.googleapis.com/token",
          iat: now,
          exp: now + 3600,
        })
      );
      const signingInput = `${header}.${claim}`;
      const pemBody = sa.private_key
        .replace(/-----BEGIN PRIVATE KEY-----/g, "")
        .replace(/-----END PRIVATE KEY-----/g, "")
        .replace(/\s+/g, "");
      const keyBytes = Uint8Array.from(atob(pemBody), (c) => c.charCodeAt(0));
      const cryptoKey = await crypto.subtle.importKey(
        "pkcs8",
        keyBytes.buffer,
        { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
        false,
        ["sign"]
      );
      const sigBuf = await crypto.subtle.sign(
        "RSASSA-PKCS1-v1_5",
        cryptoKey,
        new TextEncoder().encode(signingInput)
      );
      const jwt = `${signingInput}.${base64UrlEncode(sigBuf)}`;

      const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: `grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=${encodeURIComponent(jwt)}`,
      });
      const tokenData = await tokenRes.json();
      if (!tokenRes.ok || !tokenData.access_token) {
        throw new Error(tokenData.error_description || "Failed to obtain Google OAuth token");
      }
      _googleTokenCache = {
        email: sa.client_email,
        token: tokenData.access_token,
        expiresAt: now + Number(tokenData.expires_in || 3600),
      };
      return tokenData.access_token;
    } finally {
      _googleTokenPromise = null;
    }
  })();
  return await _googleTokenPromise;
}

async function sheetsGetValues(sheetId, range, accessToken) {
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${sheetId}/values/${encodeURIComponent(range)}`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error?.message || "Google Sheets read error");
  return data.values || [];
}

async function sheetsAppendRow(sheetId, range, row, accessToken) {
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${sheetId}/values/${encodeURIComponent(range)}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ values: [row] }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error?.message || "Google Sheets append error");
  return data;
}

async function sheetsUpdateValues(sheetId, range, values, accessToken) {
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${sheetId}/values/${encodeURIComponent(range)}?valueInputOption=USER_ENTERED`;
  const res = await fetch(url, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ values }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error?.message || "Google Sheets update error");
  return data;
}

async function sheetsAppendRows(sheetId, range, rows, accessToken) {
  if (!rows || !rows.length) return { ok: true, updates: 0 };
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${sheetId}/values/${encodeURIComponent(range)}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ values: rows }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error?.message || "Google Sheets batch append error");
  return data;
}

async function getSpreadsheetTabs(sheetId, accessToken) {
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${sheetId}?fields=sheets.properties.title`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error?.message || "Failed to list spreadsheet tabs");
  return (data.sheets || []).map((s) => s.properties?.title).filter(Boolean);
}

async function ensureSheetTab(sheetId, tabDef, accessToken) {
  const tabKey = `${sheetId}::${tabDef.title}`;
  if (_ensuredTabsCache.has(tabKey)) return;
  const existing = await getSpreadsheetTabs(sheetId, accessToken);
  if (existing.includes(tabDef.title)) {
    _ensuredTabsCache.add(tabKey);
    return;
  }
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${sheetId}:batchUpdate`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      requests: [{ addSheet: { properties: { title: tabDef.title } } }],
    }),
  });
  const data = await res.json();
  if (!res.ok && !String(data.error?.message || "").includes("already exists")) {
    throw new Error(data.error?.message || `Failed to create tab ${tabDef.title}`);
  }
  await sheetsUpdateValues(sheetId, `${tabDef.title}!A1`, [tabDef.headers], accessToken);
  _ensuredTabsCache.add(tabKey);
}

async function sendBrevoEmail(env, recipients, subject, htmlContent) {
  const apiKey = (env.BREVO_API_KEY || "").trim();
  if (!apiKey || !recipients || !recipients.length) {
    return { sent: 0, skipped: true, reason: !apiKey ? "BREVO_API_KEY not set" : "No recipients" };
  }
  const senderEmail = (env.BREVO_SENDER_EMAIL || "sandeepjethani4@gmail.com").trim();
  const senderName = (env.BREVO_SENDER_NAME || "Quantum Learnings").trim();
  // Brevo allows up to 50 recipients per API call; send individual or batched cleanly
  let sent = 0;
  const errors = [];
  for (let i = 0; i < recipients.length; i += 40) {
    const chunk = recipients.slice(i, i + 40);
    const res = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: {
        "api-key": apiKey,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        sender: { email: senderEmail, name: senderName },
        to: [{ email: senderEmail, name: senderName }],
        bcc: chunk.map((r) => ({ email: r.email, name: r.name || "Student" })),
        subject,
        htmlContent,
      }),
    });
    if (res.ok) {
      sent += chunk.length;
    } else {
      const errTxt = await res.text();
      errors.push(errTxt.slice(0, 150));
    }
  }
  return { sent, errors };
}


async function pickMcqsForTopic(env, subject, topicName, targetCount, accessToken, opts = {}) {
  const strict = Boolean(opts && opts.strict);
  const qbSheetId = (env.QUESTION_BANK_SHEET_ID || DEFAULT_QUESTION_BANK_SHEET_ID).trim();
  let tabs = [];
  if (accessToken) {
    try {
      tabs = await getSpreadsheetTabs(qbSheetId, accessToken);
    } catch {
      // Sheets unavailable / rate-limited — continue cleanly to LLM fallback below
      tabs = [];
    }
  }
  const queryTerms = [subject, topicName]
    .map((s) => String(s || "").trim().toLowerCase())
    .filter(Boolean);

  // Alias map for common subjects
  const aliasTabs = [];
  const joined = queryTerms.join(" ");
  if (/\bc\b|c programming|c\+\+/.test(joined)) aliasTabs.push("C++", ...(strict ? [] : ["DSA & Coding", "Software Engineering"]));
  if (/python/.test(joined)) aliasTabs.push("Python");
  if (/sql|mysql|postgres|database/.test(joined)) aliasTabs.push("SQL");
  if (/java\b/.test(joined)) aliasTabs.push("Java");
  if (/javascript|js\b|node/.test(joined)) aliasTabs.push("JavaScript", "Node.js");
  if (/react/.test(joined)) aliasTabs.push("React");
  if (/cloud|aws|azure|gcp/.test(joined)) aliasTabs.push("Cloud Computing", "AWS");
  if (/data|analytics|power bi|tableau|excel/.test(joined)) aliasTabs.push("Data Analytics", "Power BI", "Excel");
  if (/ml|ai|machine learning|deep learning|nlp/.test(joined)) aliasTabs.push("AI & Machine Learning", "Deep Learning", "NLP");
  if (/cyber|security/.test(joined)) aliasTabs.push("Cybersecurity");
  if (/business/.test(joined)) aliasTabs.push("Business Analysis");

  const matchedTabs = [];
  for (const t of tabs) {
    const tl = t.toLowerCase();
    if (t === "Sheet1") continue;
    const isExactOrWordMatch = queryTerms.some((qt) => tl === qt || (qt.length >= 3 && (tl.includes(qt) || qt.includes(tl))));
    if (isExactOrWordMatch || aliasTabs.includes(t)) {
      matchedTabs.push(t);
    }
  }
  // Strict mode (Adaptive Weak-Topic Practice): NEVER pollute with unrelated fallback tabs
  if (!strict) {
    for (const fb of ["General Tech", "DSA & Coding", "Aptitude & Logic"]) {
      if (tabs.includes(fb) && !matchedTabs.includes(fb)) matchedTabs.push(fb);
    }
  }

  let pool = [];
  for (const tab of matchedTabs.slice(0, 4)) {
    try {
      const rows = await sheetsGetValues(qbSheetId, `'${tab}'!A2:G250`, accessToken);
      const parsed = parseRepoMcqRows(rows);
      pool.push(...parsed);
      if (pool.length >= targetCount * 2) break;
    } catch {
      // skip unreadable tab
    }
  }

  // Deduplicate by question text
  const seen = new Set();
  const unique = [];
  for (const item of shuffleArray(pool)) {
    const key = item.q.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(item);
    }
  }

  if (strict) {
    return { questions: unique.slice(0, Math.min(targetCount, 20)), source: matchedTabs[0] || "Central Repo" };
  }

  if (unique.length >= 15) {
    return { questions: unique.slice(0, Math.min(targetCount, 20)), source: matchedTabs[0] || "Central Repo" };
  }

  // LLM fallback if central repo didn't have enough (Groq -> free OpenRouter -> paid OpenRouter last resort)
  try {
    const llmRes = await callLlmWithRouting(
      env,
      [
        { role: "system", content: "Return ONLY a valid JSON array of 15 MCQs." },
        {
          role: "user",
          content: `Generate 15 multiple-choice questions on Subject: ${subject}, Topic: ${topicName}. Return ONLY JSON array: [{"q":"...","options":["A","B","C","D"],"answer":0,"explanation":"..."}].`,
        },
      ],
      { mode: "general", temperature: 0.4, maxTokens: 2600 }
    );
    if (llmRes.ok) {
      let content = llmRes.text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
      const m = content.match(/\[[\s\S]*\]/);
      const parsed = JSON.parse(m ? m[0] : content);
      const valid = (Array.isArray(parsed) ? parsed : [])
        .filter((x) => x && x.q && Array.isArray(x.options) && x.options.length === 4 && [0, 1, 2, 3].includes(Number(x.answer)))
        .map((x) => ({
          q: String(x.q).trim(),
          options: x.options.map((o) => String(o).trim()),
          answer: Number(x.answer),
          explanation: String(x.explanation || "").trim(),
        }));
      if (valid.length >= 5) {
        return { questions: valid.slice(0, 20), source: `AI Generated (${llmRes.provider})` };
      }
    }
  } catch {
    // fall through to whatever unique questions we have
  }

  return { questions: unique.slice(0, Math.min(targetCount, 20)), source: matchedTabs[0] || "Central Repo" };
}


const _ghMemCache = new Map();

async function fetchGithubJsonFile(owner, repo, filePath, env, ttlSeconds = 60, context = null, staleSeconds = 3600) {
  const memKey = `${owner}/${repo}/${filePath}`;
  const memHit = _ghMemCache.get(memKey);
  if (memHit && Date.now() - memHit.ts < Math.min(30, ttlSeconds) * 1000) {
    return { data: memHit.data, cached: true, l1: true };
  }
  const ghUrl = `https://api.github.com/repos/${owner}/${repo}/contents/${filePath}?ref=main`;
  const cacheKey = new Request(`https://cache.quantum.internal/gh/${owner}/${repo}/${filePath}`);

  const refreshFromOrigin = async () => {
    const res = await fetch(ghUrl, {
      headers: {
        ...githubHeaders(env),
        Accept: "application/vnd.github.raw+json",
      },
    });
    if (res.status === 404) return { notFound: true };
    if (!res.ok) {
      const errText = await res.text();
      return { error: `GitHub API returned ${res.status}: ${errText}`, status: res.status };
    }
    const data = await res.json();
    _ghMemCache.set(memKey, { ts: Date.now(), data });
    try {
      if (typeof caches !== "undefined" && caches.default && (ttlSeconds > 0 || staleSeconds > 0)) {
        const stored = { _cachedAt: Date.now(), _ttlMs: ttlSeconds * 1000, data };
        await caches.default.put(
          cacheKey,
          new Response(JSON.stringify(stored), {
            headers: {
              "Content-Type": "application/json",
              "Cache-Control": `public, max-age=${Math.max(ttlSeconds, staleSeconds)}`,
            },
          })
        );
      }
    } catch {
      // non-fatal
    }
    return { data };
  };

  try {
    if (typeof caches !== "undefined" && caches.default) {
      const hit = await caches.default.match(cacheKey);
      if (hit) {
        const parsed = await hit.json();
        // Support both wrapped SWR format and legacy cached raw payloads
        if (parsed && typeof parsed === "object" && "_cachedAt" in parsed && "data" in parsed) {
          const ageMs = Date.now() - Number(parsed._cachedAt || 0);
          _ghMemCache.set(memKey, { ts: Date.now(), data: parsed.data });
          if (ageMs > Number(parsed._ttlMs || ttlSeconds * 1000) && context && typeof context.waitUntil === "function") {
            context.waitUntil(refreshFromOrigin().catch(() => {}));
          }
          return { data: parsed.data, cached: true, stale: ageMs > Number(parsed._ttlMs || ttlSeconds * 1000) };
        }
        _ghMemCache.set(memKey, { ts: Date.now(), data: parsed });
        return { data: parsed, cached: true };
      }
    }
  } catch {
    // proceed to origin fetch
  }

  return await refreshFromOrigin();
}



export {
  getGoogleAccessToken,
  sheetsGetValues,
  sheetsAppendRow,
  sheetsUpdateValues,
  sheetsAppendRows,
  getSpreadsheetTabs,
  ensureSheetTab,
  sheetsUpsertRow,
  sendBrevoEmail,
  pickMcqsForTopic,
  fetchGithubJsonFile,
};
