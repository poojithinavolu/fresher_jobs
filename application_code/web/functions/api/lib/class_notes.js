import { DEFAULT_WEBAPP_URL, DEFAULT_PROOF_FOLDER_ID, istNowStr } from "./config.js";

const PAID_OPENROUTER_DEFAULT_MODEL = "deepseek/deepseek-v4.1-flash-1214";

/**
 * Curated, token-efficient system prompt for turning raw classroom speech-to-text
 * into clear, student-friendly, structured "Today's Class Notes".
 */
const CLASS_NOTES_SYSTEM_PROMPT = `You convert raw classroom speech-to-text transcripts into clean, student-friendly "Today's Class Notes" for engineering/IT freshers.

Rules:
- Remove filler words, greetings, attendance chatter, mic/screen checks, and repetitions.
- Capture EVERY real concept, definition, example, command/code snippet, and trainer tip actually taught.
- Scale detail proportionally to what was taught: short talk = concise notes; long lecture = thorough sections. Never invent unrelated topics.
- Tone: sweet spot between simple and technical — easy to revise before an interview, clear definitions without jargon overload.
- Output ONLY valid Markdown using this exact structure (no intro/outro chatter):

# <Clear Topic Name>
> **Quick Summary:** 2-3 crisp lines summarizing what was taught today.

## 1. <Section Heading>
- **Key Point:** brief, easy-to-remember explanation
  - sub-point or practical example
\`\`\`
code / SQL / command (include ONLY if discussed)
\`\`\`

## Key Takeaways
- 3-6 punchy revision bullets

## Quick Self-Check (Interview & Revision)
1. 3-5 short questions with brief 1-line answers in parentheses`;

/**
 * Unified LLM router for Cloudflare Workers:
 * - mode = "notes"   -> PAID OpenRouter (deepseek/deepseek-v4.1-flash-1214, sort by lowest price) FIRST, then Groq, then free OpenRouter.
 * - mode = "general" -> Groq FIRST, then free OpenRouter, then PAID OpenRouter strictly as last-resort fallback.
 */
async function callLlmWithRouting(env, messages, opts = {}) {
  const mode = opts.mode === "notes" ? "notes" : "general";
  const temperature = typeof opts.temperature === "number" ? opts.temperature : (mode === "notes" ? 0.25 : 0.4);
  const maxTokens = Math.min(4500, Math.max(400, Number(opts.maxTokens) || (mode === "notes" ? 2600 : 2200)));

  const paidKey = String(env.OPENROUTER_PAID_API_KEY || "").trim();
  const paidModel = String(env.OPENROUTER_PAID_MODEL || PAID_OPENROUTER_DEFAULT_MODEL).trim();
  const groqKey = String(env.GROQ_API_KEY || "").trim();
  const freeOrKey = String(env.OPENROUTER_API_KEY || "").trim();

  const providers = [];
  if (mode === "notes") {
    if (paidKey) {
      providers.push({
        name: "openrouter_paid",
        endpoint: "https://openrouter.ai/api/v1/chat/completions",
        key: paidKey,
        model: paidModel,
        isOpenRouter: true,
        isPaid: true,
      });
    }
    if (groqKey) {
      providers.push({
        name: "groq",
        endpoint: "https://api.groq.com/openai/v1/chat/completions",
        key: groqKey,
        model: "llama-3.3-70b-versatile",
        isOpenRouter: false,
      });
    }
    if (freeOrKey) {
      providers.push({
        name: "openrouter_free",
        endpoint: "https://openrouter.ai/api/v1/chat/completions",
        key: freeOrKey,
        model: "google/gemma-4-26b-a4b-it:free",
        isOpenRouter: true,
      });
    }
  } else {
    if (groqKey) {
      providers.push({
        name: "groq",
        endpoint: "https://api.groq.com/openai/v1/chat/completions",
        key: groqKey,
        model: "llama-3.3-70b-versatile",
        isOpenRouter: false,
      });
    }
    if (freeOrKey) {
      providers.push({
        name: "openrouter_free",
        endpoint: "https://openrouter.ai/api/v1/chat/completions",
        key: freeOrKey,
        model: "google/gemma-4-26b-a4b-it:free",
        isOpenRouter: true,
      });
    }
    if (paidKey) {
      providers.push({
        name: "openrouter_paid",
        endpoint: "https://openrouter.ai/api/v1/chat/completions",
        key: paidKey,
        model: paidModel,
        isOpenRouter: true,
        isPaid: true,
      });
    }
  }

  let lastError = "No LLM API keys configured.";
  for (const prov of providers) {
    try {
      const headers = {
        Authorization: `Bearer ${prov.key}`,
        "Content-Type": "application/json",
      };
      if (prov.isOpenRouter) {
        headers["HTTP-Referer"] = "https://quantum-hr-jobs.pages.dev";
        headers["X-Title"] = "Quantum Learnings Portal";
      }
      const payload = {
        model: prov.model,
        messages,
        temperature,
        max_tokens: maxTokens,
      };
      if (prov.isPaid) {
        // Always route to the cheapest healthy provider (Baidu $0.0225/$0.09 first, graceful fallback to PrimaLabs/Doubleword)
        payload.provider = { sort: "price" };
        payload.reasoning = { enabled: false };
      } else if (prov.isOpenRouter) {
        payload.reasoning = { enabled: false };
      }

      const res = await fetch(prov.endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const errBody = await res.text().catch(() => "");
        lastError = `${prov.name} HTTP ${res.status}: ${errBody.slice(0, 180)}`;
        continue;
      }
      const data = await res.json();
      const rawContent = data?.choices?.[0]?.message?.content;
      const text = Array.isArray(rawContent)
        ? rawContent.map((p) => (typeof p === "string" ? p : p?.text || "")).join("\n").trim()
        : String(rawContent || "").trim();
      if (!text) {
        lastError = `${prov.name} returned empty content.`;
        continue;
      }
      return {
        ok: true,
        text,
        provider: prov.name,
        model: data?.model || prov.model,
        usage: data?.usage || null,
      };
    } catch (err) {
      lastError = `${prov.name}: ${err?.message || String(err)}`;
    }
  }
  return { ok: false, error: lastError };
}

/**
 * Strip SRT/VTT timestamps and clean excessive blank lines so speech-to-text exports waste zero tokens.
 */
function cleanTranscriptText(raw) {
  let s = String(raw || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  s = s.replace(/^WEBVTT[^\n]*\n+/i, "");
  // Remove SRT index numbers and timestamp ranges like "00:01:23,456 --> 00:01:27,890"
  s = s.replace(/^\d+\s*$/gm, "");
  s = s.replace(/^\d{1,2}:\d{2}:\d{2}[.,]\d{3}\s*-->\s*\d{1,2}:\d{2}:\d{2}[.,]\d{3}.*$/gm, "");
  s = s.replace(/\[\d{1,2}:\d{2}(?::\d{2})?\]/g, "");
  s = s.replace(/[ \t]{2,}/g, " ");
  s = s.replace(/\n{3,}/g, "\n\n");
  return s.trim();
}

function estimateClassNotesMaxTokens(wordCount) {
  const wc = Math.max(50, Number(wordCount) || 0);
  // Scales smoothly: ~250 words -> ~950 tokens, ~1500 words -> ~1750, ~6000 words -> ~3800
  return Math.min(4000, Math.max(950, Math.round(wc * 0.52 + 800)));
}

// ---------------------------------------------------------------------------
// ZERO-DEPENDENCY PURE-JS MULTI-PAGE PDF 1.4 BUILDER (Cloudflare Workers safe)
// ---------------------------------------------------------------------------
function toPdfSafeAscii(str) {
  return String(str || "")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/\u2026/g, "...")
    .replace(/[\u2192\u2794\u27A1]/g, "->")
    .replace(/[\u2190]/g, "<-")
    .replace(/[\u2022\u25CF\u25AA]/g, "-")
    .replace(/[\u2713\u2714\u2705]/g, "[OK]")
    .replace(/\u00A0/g, " ")
    .replace(/[^\x20-\x7E]/g, "");
}

function pdfEscape(str) {
  return toPdfSafeAscii(str)
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)");
}

function wrapTextLines(text, maxChars) {
  const clean = toPdfSafeAscii(text).trim();
  if (!clean) return [""];
  const words = clean.split(/\s+/);
  const lines = [];
  let cur = "";
  for (const w of words) {
    if (!cur) {
      cur = w;
    } else if (cur.length + 1 + w.length <= maxChars) {
      cur += " " + w;
    } else {
      lines.push(cur);
      if (w.length > maxChars) {
        for (let i = 0; i < w.length; i += maxChars) {
          lines.push(w.slice(i, i + maxChars));
        }
        cur = "";
      } else {
        cur = w;
      }
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

function stripInlineMd(str) {
  return String(str || "")
    .replace(/\*\*(.*?)\*\*/g, "$1")
    .replace(/__(.*?)__/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^\*(?!\s)(.*?)\*$/, "$1")
    .trim();
}

function parseMarkdownToBlocks(md) {
  const lines = String(md || "").replace(/\r\n/g, "\n").split("\n");
  const blocks = [];
  let inCode = false;
  let codeBuf = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (/^```/.test(trimmed)) {
      if (!inCode) {
        inCode = true;
        codeBuf = [];
      } else {
        inCode = false;
        if (codeBuf.length) blocks.push({ type: "code", lines: codeBuf });
        codeBuf = [];
      }
      continue;
    }
    if (inCode) {
      codeBuf.push(rawLine.slice(0, 96));
      continue;
    }
    if (!trimmed) {
      blocks.push({ type: "spacer" });
      continue;
    }
    if (/^---+$/.test(trimmed)) {
      blocks.push({ type: "hr" });
      continue;
    }
    if (/^#\s+/.test(trimmed)) {
      blocks.push({ type: "h1", text: stripInlineMd(trimmed.replace(/^#\s+/, "")) });
      continue;
    }
    if (/^##\s+/.test(trimmed)) {
      blocks.push({ type: "h2", text: stripInlineMd(trimmed.replace(/^##\s+/, "")) });
      continue;
    }
    if (/^###\s+/.test(trimmed)) {
      blocks.push({ type: "h3", text: stripInlineMd(trimmed.replace(/^###\s+/, "")) });
      continue;
    }
    if (/^>\s*/.test(trimmed)) {
      blocks.push({ type: "callout", text: stripInlineMd(trimmed.replace(/^>\s*/, "")) });
      continue;
    }
    const leadSpaces = rawLine.match(/^(\s*)/)?.[1]?.length || 0;
    if (/^[-*]\s+/.test(trimmed)) {
      const content = stripInlineMd(trimmed.replace(/^[-*]\s+/, ""));
      const boldMatch = /^([^:]{2,48}):\s+(.*)$/.exec(content);
      blocks.push({
        type: leadSpaces >= 2 ? "subbullet" : "bullet",
        lead: boldMatch ? boldMatch[1] + ":" : "",
        text: boldMatch ? boldMatch[2] : content,
      });
      continue;
    }
    const numMatch = /^(\d+)[.)]\s+(.*)$/.exec(trimmed);
    if (numMatch) {
      blocks.push({
        type: "number",
        lead: `${numMatch[1]}.`,
        text: stripInlineMd(numMatch[2]),
      });
      continue;
    }
    blocks.push({ type: "para", text: stripInlineMd(trimmed) });
  }
  if (codeBuf.length) blocks.push({ type: "code", lines: codeBuf });
  return blocks;
}

function uint8ToBase64(bytes) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/**
 * Generates a crisp A4 multi-page PDF 1.4 document from structured Markdown notes.
 * Returns { base64, byteLength, pageCount }.
 */
function buildClassNotesPdfBase64(meta, markdownText) {
  const PAGE_W = 595.28;
  const PAGE_H = 841.89;
  const MARGIN_X = 46;
  const CONTENT_W = PAGE_W - MARGIN_X * 2;
  const TOP_Y = 790;
  const BOTTOM_Y = 58;

  const pages = [];
  let cmds = [];
  let y = TOP_Y;

  const pushPage = () => {
    pages.push(cmds);
    cmds = [];
    y = TOP_Y;
  };
  const ensureSpace = (needed) => {
    if (y - needed < BOTTOM_Y) pushPage();
  };

  // --- Cover Header Banner on Page 1 ---
  cmds.push("0.04 0.33 0.55 rg"); // Quantum brand navy-blue
  cmds.push(`0 ${PAGE_H - 96} ${PAGE_W} 96 re f`);
  cmds.push("0.05 0.58 0.53 rg"); // Teal accent stripe
  cmds.push(`0 ${PAGE_H - 101} ${PAGE_W} 5 re f`);

  cmds.push("1 1 1 rg");
  cmds.push(`BT /F2 9 Tf ${MARGIN_X} ${PAGE_H - 28} Td (QUANTUM LEARNINGS  |  TODAY'S CLASS NOTES) Tj ET`);

  const titleLines = wrapTextLines(meta.topic_title || "Class Notes", 52).slice(0, 2);
  let ty = PAGE_H - 52;
  for (const tl of titleLines) {
    cmds.push(`BT /F2 17 Tf ${MARGIN_X} ${ty} Td (${pdfEscape(tl)}) Tj ET`);
    ty -= 20;
  }

  const metaLine = [
    meta.batch_name ? `Batch: ${meta.batch_name}` : "",
    meta.faculty_name ? `Trainer: ${meta.faculty_name}` : "",
    meta.att_date ? `Date: ${meta.att_date}` : "",
  ].filter(Boolean).join("   |   ");
  cmds.push("0.86 0.93 0.99 rg");
  cmds.push(`BT /F1 8.5 Tf ${MARGIN_X} ${PAGE_H - 87} Td (${pdfEscape(metaLine)}) Tj ET`);

  y = PAGE_H - 124;

  // --- Render Markdown Blocks ---
  const blocks = parseMarkdownToBlocks(markdownText);
  let skippedFirstH1 = false;
  for (const b of blocks) {
    if (b.type === "spacer") {
      y -= 6;
      continue;
    }
    if (b.type === "hr") {
      ensureSpace(14);
      cmds.push("0.82 0.86 0.90 RG 0.8 w");
      cmds.push(`${MARGIN_X} ${y} m ${PAGE_W - MARGIN_X} ${y} l S`);
      y -= 12;
      continue;
    }
    if (b.type === "h1") {
      // Avoid duplicating the banner title if the LLM echoed the same heading first
      if (!skippedFirstH1) {
        skippedFirstH1 = true;
        continue;
      }
      const lines = wrapTextLines(b.text, 58);
      ensureSpace(lines.length * 18 + 14);
      y -= 6;
      cmds.push("0.04 0.33 0.55 rg");
      for (const ln of lines) {
        cmds.push(`BT /F2 14 Tf ${MARGIN_X} ${y} Td (${pdfEscape(ln)}) Tj ET`);
        y -= 18;
      }
      y -= 4;
      continue;
    }
    if (b.type === "h2") {
      const lines = wrapTextLines(b.text, 66);
      ensureSpace(lines.length * 16 + 22);
      y -= 8;
      cmds.push("0.04 0.33 0.55 rg");
      for (const ln of lines) {
        cmds.push(`BT /F2 12 Tf ${MARGIN_X} ${y} Td (${pdfEscape(ln)}) Tj ET`);
        y -= 15;
      }
      cmds.push("0.05 0.58 0.53 RG 1.2 w");
      cmds.push(`${MARGIN_X} ${y + 9} m ${PAGE_W - MARGIN_X} ${y + 9} l S`);
      y -= 4;
      continue;
    }
    if (b.type === "h3") {
      const lines = wrapTextLines(b.text, 76);
      ensureSpace(lines.length * 14 + 10);
      y -= 4;
      cmds.push("0.12 0.16 0.23 rg");
      for (const ln of lines) {
        cmds.push(`BT /F2 10.5 Tf ${MARGIN_X} ${y} Td (${pdfEscape(ln)}) Tj ET`);
        y -= 14;
      }
      continue;
    }
    if (b.type === "callout") {
      const lines = wrapTextLines(b.text, 80);
      const boxH = lines.length * 13.5 + 14;
      ensureSpace(boxH + 8);
      cmds.push("0.94 0.97 1.00 rg");
      cmds.push(`${MARGIN_X} ${y - boxH + 10} ${CONTENT_W} ${boxH} re f`);
      cmds.push("0.04 0.33 0.55 rg");
      cmds.push(`${MARGIN_X} ${y - boxH + 10} 3.5 ${boxH} re f`);
      cmds.push("0.10 0.20 0.32 rg");
      let cy = y - 3;
      for (const ln of lines) {
        cmds.push(`BT /F1 9.5 Tf ${MARGIN_X + 12} ${cy} Td (${pdfEscape(ln)}) Tj ET`);
        cy -= 13.5;
      }
      y -= boxH + 6;
      continue;
    }
    if (b.type === "code") {
      const safeLines = b.lines.map((l) => toPdfSafeAscii(l));
      const boxH = safeLines.length * 12 + 12;
      ensureSpace(Math.min(boxH + 8, 220));
      const drawLines = safeLines.slice(0, 45);
      const drawH = drawLines.length * 12 + 12;
      if (y - drawH < BOTTOM_Y) pushPage();
      cmds.push("0.95 0.96 0.97 rg");
      cmds.push(`${MARGIN_X + 6} ${y - drawH + 9} ${CONTENT_W - 12} ${drawH} re f`);
      cmds.push("0.82 0.85 0.89 RG 0.6 w");
      cmds.push(`${MARGIN_X + 6} ${y - drawH + 9} ${CONTENT_W - 12} ${drawH} re S`);
      cmds.push("0.11 0.16 0.23 rg");
      let cy = y - 4;
      for (const ln of drawLines) {
        cmds.push(`BT /F3 8.5 Tf ${MARGIN_X + 14} ${cy} Td (${pdfEscape(ln.slice(0, 86))}) Tj ET`);
        cy -= 12;
      }
      y -= drawH + 6;
      continue;
    }
    if (b.type === "bullet" || b.type === "subbullet" || b.type === "number") {
      const indent = b.type === "subbullet" ? 24 : 10;
      const prefix = b.type === "number" ? b.lead + " " : (b.type === "subbullet" ? "- " : "* ");
      const fullText = b.lead && b.type !== "number" ? `${b.lead} ${b.text}` : b.text;
      const maxChars = b.type === "subbullet" ? 78 : 83;
      const lines = wrapTextLines(fullText, maxChars);
      ensureSpace(lines.length * 13.5 + 3);
      cmds.push(b.type === "subbullet" ? "0.24 0.30 0.38 rg" : "0.08 0.12 0.18 rg");
      lines.forEach((ln, i) => {
        const drawPrefix = i === 0 ? prefix : "  ";
        cmds.push(`BT /F1 ${b.type === "subbullet" ? 9.2 : 9.8} Tf ${MARGIN_X + indent} ${y} Td (${pdfEscape(drawPrefix + ln)}) Tj ET`);
        y -= 13.5;
      });
      y -= 1.5;
      continue;
    }
    // Plain paragraph
    const lines = wrapTextLines(b.text, 88);
    ensureSpace(lines.length * 13.5 + 4);
    cmds.push("0.12 0.16 0.23 rg");
    for (const ln of lines) {
      cmds.push(`BT /F1 9.8 Tf ${MARGIN_X} ${y} Td (${pdfEscape(ln)}) Tj ET`);
      y -= 13.5;
    }
    y -= 3;
  }

  pages.push(cmds);
  const totalPages = pages.length;

  // Add subtle footer to every page
  pages.forEach((pCmds, idx) => {
    pCmds.push("0.85 0.88 0.92 RG 0.6 w");
    pCmds.push(`${MARGIN_X} 42 m ${PAGE_W - MARGIN_X} 42 l S`);
    pCmds.push("0.42 0.46 0.53 rg");
    const footLeft = `Quantum Learnings | Class Notes (${meta.att_date || istNowStr().slice(0, 10)})`;
    const footRight = `Page ${idx + 1} of ${totalPages}`;
    pCmds.push(`BT /F1 8 Tf ${MARGIN_X} 29 Td (${pdfEscape(footLeft)}) Tj ET`);
    pCmds.push(`BT /F1 8 Tf ${PAGE_W - MARGIN_X - 52} 29 Td (${pdfEscape(footRight)}) Tj ET`);
  });

  // Assemble PDF 1.4 objects
  const objects = [];
  const addObj = (body) => {
    objects.push(body);
    return objects.length; // 1-indexed
  };

  const font1Id = addObj("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const font2Id = addObj("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>");
  const font3Id = addObj("<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>");
  const pagesObjId = addObj(""); // placeholder

  const pageObjIds = [];
  for (const pCmds of pages) {
    const stream = pCmds.join("\n");
    const contentId = addObj(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    const pId = addObj(
      `<< /Type /Page /Parent ${pagesObjId} 0 R /MediaBox [0 0 ${PAGE_W.toFixed(2)} ${PAGE_H.toFixed(2)}] ` +
      `/Resources << /Font << /F1 ${font1Id} 0 R /F2 ${font2Id} 0 R /F3 ${font3Id} 0 R >> >> ` +
      `/Contents ${contentId} 0 R >>`
    );
    pageObjIds.push(pId);
  }

  objects[pagesObjId - 1] = `<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageObjIds.length} >>`;
  const catalogId = addObj(`<< /Type /Catalog /Pages ${pagesObjId} 0 R >>`);

  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xrefPos = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += "0000000000 65535 f \n";
  for (let i = 1; i <= objects.length; i++) {
    pdf += String(offsets[i]).padStart(10, "0") + " 00000 n \n";
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefPos}\n%%EOF`;

  const bytes = new TextEncoder().encode(pdf);
  return {
    base64: uint8ToBase64(bytes),
    byteLength: bytes.length,
    pageCount: totalPages,
  };
}

/**
 * Uploads the generated Class Notes PDF to Google Drive using the existing Apps Script WebApp.
 */
async function uploadClassNotesPdfToDrive(env, meta, pdfBase64) {
  const webappUrl = (env.NEW_DRIVE_WEBAPP_URL || DEFAULT_WEBAPP_URL).trim();
  const folderId = (env.CLASS_NOTES_FOLDER_ID || env.PROOF_FOLDER_ID || DEFAULT_PROOF_FOLDER_ID).trim();
  const safeTopic = String(meta.topic_title || "ClassNotes").replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 48) || "ClassNotes";
  const safeDonor = String(meta.donor || "General").replace(/[^a-zA-Z0-9]+/g, "_").slice(0, 24) || "General";
  const stamp = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().replace(/[:.T-]/g, "").slice(0, 14);
  const fileName = `${meta.att_date || istNowStr().slice(0, 10)}_${safeTopic}_${stamp}.pdf`;

  const res = await fetch(webappUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      action: "upload_proof",
      folderId,
      company: `ClassNotes_${safeDonor}`,
      title: meta.batch_name || "General",
      fileName,
      mimeType: "application/pdf",
      base64: pdfBase64,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok || !data.file_url) {
    return { ok: false, error: data.error || `Drive upload HTTP ${res.status}` };
  }
  return {
    ok: true,
    file_id: data.file_id || "",
    file_url: data.file_url,
    folder_url: data.folder_url || "",
    file_name: fileName,
  };
}

export {
  CLASS_NOTES_SYSTEM_PROMPT,
  callLlmWithRouting,
  cleanTranscriptText,
  estimateClassNotesMaxTokens,
  buildClassNotesPdfBase64,
  uploadClassNotesPdfToDrive,
};
