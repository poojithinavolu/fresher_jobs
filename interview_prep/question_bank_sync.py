"""
Central Skill Question Bank Sync Engine
=======================================
Maintains a central Google Sheet (`QUESTION_BANK_SHEET_ID`) with:
- One sub-sheet (tab) per normalized technical topic (e.g., Python, SQL, Java, AWS,
  Cloud Computing, Power BI, Excel, React, Data Analytics, Cybersecurity, Aptitude & Logic)
  containing deduplicated MCQs.
- One dedicated `Coding Questions` sub-sheet storing coding problems without answers.
"""
from __future__ import annotations

import json
import os
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

DEFAULT_QUESTION_BANK_SHEET_ID = "1vorhN7QsDVYRjDGTO95IGXgNuxc3eCweUj7xBQRe60g"
_IST_TZ = timezone(timedelta(hours=5, minutes=30))

MCQ_HEADERS = [
    "Question", "Option A", "Option B", "Option C", "Option D",
    "Correct Answer", "Explanation", "Source Company", "Source Role", "Added Date",
]
CODING_HEADERS = [
    "Topic", "Coding Question", "Difficulty", "Source Company", "Source Role", "Added Date",
]

TOPIC_ALIASES = {
    "py": "Python",
    "python": "Python",
    "python 3": "Python",
    "python3": "Python",
    "pandas": "Python",
    "numpy": "Python",
    "sql": "SQL",
    "mysql": "SQL",
    "postgresql": "SQL",
    "postgres": "SQL",
    "tsql": "SQL",
    "pl/sql": "SQL",
    "database": "SQL",
    "databases": "SQL",
    "java": "Java",
    "core java": "Java",
    "spring": "Java",
    "spring boot": "Java",
    "aws": "AWS",
    "amazon web services": "AWS",
    "cloud": "Cloud Computing",
    "cloud computing": "Cloud Computing",
    "azure": "Cloud Computing",
    "gcp": "Cloud Computing",
    "power bi": "Power BI",
    "powerbi": "Power BI",
    "tableau": "Data Visualization",
    "excel": "Excel",
    "ms excel": "Excel",
    "microsoft excel": "Excel",
    "react": "React",
    "reactjs": "React",
    "react.js": "React",
    "javascript": "JavaScript",
    "js": "JavaScript",
    "typescript": "JavaScript",
    "node": "Node.js",
    "nodejs": "Node.js",
    "node.js": "Node.js",
    "html": "Web Development",
    "css": "Web Development",
    "web": "Web Development",
    "web development": "Web Development",
    "c++": "C++",
    "cpp": "C++",
    "dsa": "DSA & Coding",
    "data structures": "DSA & Coding",
    "algorithms": "DSA & Coding",
    "coding": "DSA & Coding",
    "cybersecurity": "Cybersecurity",
    "cyber security": "Cybersecurity",
    "vapt": "Cybersecurity",
    "security": "Cybersecurity",
    "machine learning": "AI & Machine Learning",
    "ml": "AI & Machine Learning",
    "ai": "AI & Machine Learning",
    "data analytics": "Data Analytics",
    "data analysis": "Data Analytics",
    "statistics": "Data Analytics",
    "business analysis": "Business Analysis",
    "business analyst": "Business Analysis",
    "aptitude": "Aptitude & Logic",
    "logic": "Aptitude & Logic",
    "logical reasoning": "Aptitude & Logic",
    "reasoning": "Aptitude & Logic",
    "git": "Software Engineering",
    "software engineering": "Software Engineering",
    "testing": "Software Engineering",
}


def sanitize_tab_name(name: str) -> str:
    cleaned = re.sub(r"[\[\]:*?/\\]", " ", str(name or "").strip())
    cleaned = " ".join(cleaned.split()).strip()
    return (cleaned or "General Tech")[:95]


def normalize_topic(raw_topic: str = "", question_text: str = "", role_text: str = "") -> str:
    raw = " ".join(str(raw_topic or "").strip().lower().split())
    if raw in TOPIC_ALIASES:
        return TOPIC_ALIASES[raw]
    for alias, canonical in TOPIC_ALIASES.items():
        if raw and (raw == alias or re.search(rf"\b{re.escape(alias)}\b", raw)):
            return canonical

    hay = f"{question_text} {role_text}".lower()
    keyword_rules = [
        ("Python", r"\b(python|pandas|dataframe|numpy|list comprehension|dict|tuple|def )\b"),
        ("SQL", r"\b(sql|select |join |group by|having |primary key|foreign key|rdbms|mysql|postgres|query)\b"),
        ("Java", r"\b(java|jvm|jdk|spring boot|hashmap|arraylist|public static void)\b"),
        ("AWS", r"\b(aws|ec2|s3|lambda|iam|vpc|rds|cloudformation)\b"),
        ("Cloud Computing", r"\b(cloud computing|azure|gcp|iaas|paas|saas|virtualization|kubernetes|docker)\b"),
        ("Power BI", r"\b(power bi|dax|power query|slicer)\b"),
        ("Excel", r"\b(excel|vlookup|xlookup|pivot table|spreadsheet)\b"),
        ("React", r"\b(react|jsx|usestate|useeffect|virtual dom|redux)\b"),
        ("JavaScript", r"\b(javascript|node\.js|async/await|promise|closure|es6|dom)\b"),
        ("Cybersecurity", r"\b(vapt|owasp|xss|sql injection|csrf|firewall|vulnerability|penetration|encryption|ssl|tls)\b"),
        ("AI & Machine Learning", r"\b(machine learning|neural network|regression|classification|overfitting|llm|transformer|gradient)\b"),
        ("Data Analytics", r"\b(kpi|mean|median|standard deviation|correlation|p-value|outlier|a/b test|etl)\b"),
        ("Business Analysis", r"\b(requirement|stakeholder|user story|brd|frd|agile|scrum|swot|use case)\b"),
        ("DSA & Coding", r"\b(time complexity|big o|binary search|linked list|stack|queue|recursion|sorting|tree|graph)\b"),
        ("Aptitude & Logic", r"\b(probability|percentage|ratio|profit|average|train|speed|logical|sequence)\b"),
    ]
    for canonical, pattern in keyword_rules:
        if re.search(pattern, hay):
            return canonical
    return sanitize_tab_name(raw_topic) if raw_topic else "General Tech"


def normalize_question_key(text: str) -> str:
    s = re.sub(r"['’`]", "", str(text or "").lower())
    s = re.sub(r"[^a-z0-9\s]", " ", s)
    return " ".join(s.split())


def _is_coding_question(q_text: str) -> bool:
    low = str(q_text or "").lower()
    return any(
        k in low
        for k in (
            "write a program", "write a function", "write code", "implement a",
            "coding problem", "given an array", "given a string", "return the",
            "time complexity", "algorithm to",
        )
    )


def _resolve_credentials_path() -> Optional[str]:
    cred_path = os.getenv("GOOGLE_SERVICE_ACCOUNT_FILE", "credentials.json")
    if not os.path.isabs(cred_path):
        base = Path(__file__).resolve().parent.parent
        candidate = base / cred_path
        if candidate.exists():
            return str(candidate)
    if os.path.exists(cred_path):
        return cred_path
    return None


def _collect_cached_coding_questions(interview_docs_dir: Optional[str] = None) -> List[Dict[str, str]]:
    """Collects coding questions (without answers) from cached interview_prep JSONs if present."""
    docs_root = Path(
        interview_docs_dir
        or Path(__file__).resolve().parent.parent / "output" / "interview_docs"
    )
    if not docs_root.exists():
        return []
    coding_items: List[Dict[str, str]] = []
    for jf in docs_root.rglob("*.json"):
        try:
            data = json.loads(jf.read_text(encoding="utf-8"))
        except Exception:
            continue
        company = str(data.get("company") or "").strip()
        role = str(data.get("title") or data.get("role") or "").strip()
        for q in data.get("coding_questions", []) or []:
            q_text = str(q.get("question") or q.get("problem") or q if isinstance(q, str) else "").strip()
            if not q_text:
                continue
            topic = normalize_topic(str(q.get("topic") or "") if isinstance(q, dict) else "", q_text, role)
            diff = str(q.get("difficulty") or "Entry-Level") if isinstance(q, dict) else "Entry-Level"
            coding_items.append({
                "topic": topic,
                "question": q_text,
                "difficulty": diff,
                "company": company,
                "role": role,
            })
    return coding_items


def sync_question_bank(
    assessments_map_path: Optional[str] = None,
    spreadsheet_id: Optional[str] = None,
    coding_items: Optional[List[Dict[str, str]]] = None,
) -> Dict[str, Any]:
    """
    Syncs unique MCQs from `.github/assessments_map.json` (by normalized topic tab)
    and coding questions (without answers, into `Coding Questions` tab) into the
    Central Skill Question Bank Google Sheet.
    """
    sid = (
        spreadsheet_id
        or os.getenv("QUESTION_BANK_SHEET_ID", DEFAULT_QUESTION_BANK_SHEET_ID)
    ).strip()
    if not sid:
        return {"synced": False, "reason": "missing_sheet_id"}

    cred_path = _resolve_credentials_path()
    if not cred_path:
        return {"synced": False, "reason": "missing_credentials"}

    base_dir = Path(__file__).resolve().parent.parent / ".github"
    map_path = Path(assessments_map_path or (base_dir / "assessments_map.json"))
    assess_map: Dict[str, Any] = {}
    if map_path.exists():
        try:
            assess_map = json.loads(map_path.read_text(encoding="utf-8")) or {}
        except Exception:
            assess_map = {}

    extra_coding = coding_items if coding_items is not None else _collect_cached_coding_questions()
    if not assess_map and not extra_coding:
        return {"synced": True, "mcqs_added": 0, "coding_added": 0, "tabs_updated": 0}

    try:
        import gspread
        from google.oauth2.service_account import Credentials

        creds = Credentials.from_service_account_file(
            cred_path,
            scopes=["https://www.googleapis.com/auth/spreadsheets"],
        )
        gc = gspread.authorize(creds)
        sh = gc.open_by_key(sid)
    except Exception as exc:
        print(f"[!] Question Bank sync skipped (Sheets error): {exc}")
        return {"synced": False, "reason": str(exc)}

    today_str = datetime.now(_IST_TZ).strftime("%Y-%m-%d")
    letters = ["A", "B", "C", "D"]

    # Group incoming MCQs by canonical topic
    mcqs_by_topic: Dict[str, List[List[str]]] = {}
    coding_rows: List[List[str]] = []

    for entry in assess_map.values():
        if not isinstance(entry, dict):
            continue
        company = str(entry.get("company") or "").strip()
        role = str(entry.get("title") or "").strip()
        for item in entry.get("questions", []) or []:
            q_text = str(item.get("q") or "").strip()
            opts = item.get("options") or []
            ans_idx = item.get("answer")
            if not q_text or len(opts) != 4 or ans_idx not in (0, 1, 2, 3):
                continue
            topic = normalize_topic(str(item.get("topic") or ""), q_text, role)
            mcqs_by_topic.setdefault(topic, []).append([
                q_text,
                str(opts[0]).strip(),
                str(opts[1]).strip(),
                str(opts[2]).strip(),
                str(opts[3]).strip(),
                f"{letters[ans_idx]} ({str(opts[ans_idx]).strip()})",
                str(item.get("explanation") or "").strip(),
                company,
                role,
                today_str,
            ])
        for cq in entry.get("coding_questions", []) or []:
            q_text = str(cq.get("question") or cq if isinstance(cq, str) else "").strip()
            if q_text:
                topic = normalize_topic(str(cq.get("topic") or "") if isinstance(cq, dict) else "", q_text, role)
                diff = str(cq.get("difficulty") or "Entry-Level") if isinstance(cq, dict) else "Entry-Level"
                coding_rows.append([topic, q_text, diff, company, role, today_str])

    for ci in extra_coding:
        coding_rows.append([
            ci["topic"], ci["question"], ci["difficulty"],
            ci["company"], ci["role"], today_str,
        ])

    from sheet_session import retry_sheets_call

    existing_ws = {ws.title: ws for ws in retry_sheets_call(lambda: sh.worksheets(), "QB worksheets()")}
    mcqs_added = 0
    coding_added = 0
    tabs_updated = 0

    # Batch-fetch header + existing question column for ALL existing target tabs (50 ranges/call)
    # Replaces N * 2 individual row_values(1)/col_values(1) calls (368 reads -> ~4 reads!).
    mcq_tab_titles = [sanitize_tab_name(t) for t in mcqs_by_topic.keys()]
    ranges_to_fetch: List[str] = []
    tab_col_map: Dict[str, int] = {}
    for tt in mcq_tab_titles:
        if tt in existing_ws:
            ranges_to_fetch.append(f"'{tt}'!A1:A")
            tab_col_map[tt] = len(ranges_to_fetch) - 1
    code_range_idx: Optional[int] = None
    if (coding_rows or "Coding Questions" in existing_ws) and "Coding Questions" in existing_ws:
        ranges_to_fetch.append("'Coding Questions'!B1:B")
        code_range_idx = len(ranges_to_fetch) - 1

    batched_cols: Dict[str, List[str]] = {}
    if ranges_to_fetch and hasattr(sh, "values_batch_get"):
        chunk_size = 50
        for ci in range(0, len(ranges_to_fetch), chunk_size):
            chunk = ranges_to_fetch[ci:ci + chunk_size]
            res = retry_sheets_call(
                lambda c=chunk: sh.values_batch_get(c),
                f"QB values_batch_get({ci}:{ci + len(chunk)})",
            )
            vrs = (res or {}).get("valueRanges") or []
            for offset, vr in enumerate(vrs):
                r_key = chunk[offset]
                vals = vr.get("values") or []
                batched_cols[r_key] = [str(r[0]) if r else "" for r in vals]

    def _to_cell_data(val: Any) -> Dict[str, Any]:
        if isinstance(val, bool):
            return {"userEnteredValue": {"boolValue": val}}
        if isinstance(val, (int, float)):
            return {"userEnteredValue": {"numberValue": val}}
        return {"userEnteredValue": {"stringValue": str("" if val is None else val)}}

    def _is_real_sheet_id(ws_obj: Any) -> bool:
        sid_val = getattr(ws_obj, "id", None)
        return isinstance(sid_val, int) and not isinstance(sid_val, bool)

    pending_header_updates: List[Dict[str, Any]] = []

    def _ensure_tab_fast(tab_title: str, headers: List[str], preloaded_col: Optional[List[str]]):
        if tab_title in existing_ws:
            ws = existing_ws[tab_title]
            has_header = bool(preloaded_col and preloaded_col[0].strip()) if preloaded_col is not None else bool(ws.row_values(1))
            if not has_header:
                pending_header_updates.append({"range": f"'{tab_title}'!A1", "values": [headers]})
            return ws
        ws = retry_sheets_call(
            lambda: sh.add_worksheet(title=tab_title, rows=1000, cols=len(headers) + 2),
            f"QB add_worksheet {tab_title}",
        )
        pending_header_updates.append({"range": f"'{tab_title}'!A1", "values": [headers]})
        try:
            ws.freeze(rows=1)
        except Exception:
            pass
        existing_ws[tab_title] = ws
        return ws

    pending_appends: List[Tuple[str, Any, List[List[Any]]]] = []

    for topic, rows in mcqs_by_topic.items():
        tab_title = sanitize_tab_name(topic)
        r_key = f"'{tab_title}'!A1:A"
        pre_col = batched_cols.get(r_key) if tab_title in existing_ws else None
        ws = _ensure_tab_fast(tab_title, MCQ_HEADERS, pre_col)
        existing_q_col = pre_col[1:] if pre_col is not None else (ws.col_values(1)[1:] if tab_title in tab_col_map else [])
        seen_keys = {normalize_question_key(q) for q in existing_q_col if q}
        to_append = []
        for row in rows:
            qk = normalize_question_key(row[0])
            if qk and qk not in seen_keys:
                seen_keys.add(qk)
                to_append.append(row)
        if to_append:
            pending_appends.append((tab_title, ws, to_append))
            mcqs_added += len(to_append)
            tabs_updated += 1

    if coding_rows or "Coding Questions" in existing_ws:
        c_key = "'Coding Questions'!B1:B"
        pre_code = batched_cols.get(c_key) if "Coding Questions" in existing_ws else None
        ws_code = _ensure_tab_fast("Coding Questions", CODING_HEADERS, pre_code)
        existing_code_col = pre_code[1:] if pre_code is not None else (ws_code.col_values(2)[1:] if code_range_idx is not None else [])
        seen_code = {normalize_question_key(q) for q in existing_code_col if q}
        code_append = []
        for row in coding_rows:
            qk = normalize_question_key(row[1])
            if qk and qk not in seen_code:
                seen_code.add(qk)
                code_append.append(row)
        if code_append:
            pending_appends.append(("Coding Questions", ws_code, code_append))
            coding_added += len(code_append)
            tabs_updated += 1

    # Flush all missing headers in a single batched write call
    if pending_header_updates:
        if hasattr(sh, "values_batch_update"):
            retry_sheets_call(
                lambda data=pending_header_updates: sh.values_batch_update(
                    {"valueInputOption": "RAW", "data": data}
                ),
                f"QB headers batch ({len(pending_header_updates)} tabs)",
            )
        else:
            for item in pending_header_updates:
                tab = item["range"].split("!")[0].strip("'")
                ws_h = existing_ws[tab]
                retry_sheets_call(lambda w=ws_h, vals=item["values"]: w.update(values=vals, range_name="A1"), f"QB header {tab}")

    # Flush all tab row appends in batched appendCells requests (1 write call instead of N)
    if pending_appends:
        use_batch = hasattr(sh, "batch_update") and all(_is_real_sheet_id(ws_obj) for _, ws_obj, _ in pending_appends)
        if use_batch:
            chunk_reqs: List[Dict[str, Any]] = []
            chunk_rows = 0
            chunk_idx = 0
            for tab_title, ws_obj, data in pending_appends:
                req = {
                    "appendCells": {
                        "sheetId": ws_obj.id,
                        "rows": [{"values": [_to_cell_data(v) for v in row]} for row in data],
                        "fields": "userEnteredValue",
                    }
                }
                if chunk_reqs and (len(chunk_reqs) >= 20 or chunk_rows + len(data) > 500):
                    chunk_idx += 1
                    payload = {"requests": chunk_reqs}
                    retry_sheets_call(
                        lambda b=payload: sh.batch_update(b),
                        f"QB batch_update chunk #{chunk_idx} ({len(chunk_reqs)} tabs, {chunk_rows} rows)",
                    )
                    chunk_reqs = []
                    chunk_rows = 0
                chunk_reqs.append(req)
                chunk_rows += len(data)
            if chunk_reqs:
                chunk_idx += 1
                payload = {"requests": chunk_reqs}
                retry_sheets_call(
                    lambda b=payload: sh.batch_update(b),
                    f"QB batch_update chunk #{chunk_idx} ({len(chunk_reqs)} tabs, {chunk_rows} rows)",
                )
        else:
            for tab_title, ws_obj, data in pending_appends:
                retry_sheets_call(
                    lambda w=ws_obj, d=data: w.append_rows(d, value_input_option="RAW"),
                    f"QB append {tab_title}",
                )

    # Remove empty default Sheet1 if topic tabs exist
    if "Sheet1" in existing_ws and len(existing_ws) > 1:
        try:
            if not existing_ws["Sheet1"].get_all_values():
                sh.del_worksheet(existing_ws["Sheet1"])
        except Exception:
            pass

    print(f"[✓] Question Bank Sync: +{mcqs_added} unique MCQs, +{coding_added} coding questions across {tabs_updated} tab(s).")
    return {
        "synced": True,
        "mcqs_added": mcqs_added,
        "coding_added": coding_added,
        "tabs_updated": tabs_updated,
        "sheet_id": sid,
    }
