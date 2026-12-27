"""
Read-only before/after benchmark harness for the scraper pipeline.
Replays the Run #119 workload (3 spreadsheets, 473 rows, 5 new jobs,
121 cached assessment jobs / 182 QB tabs, 100%-429 OpenRouter + 5%-429 Groq)
WITHOUT touching live Google Sheets or spending any LLM credits.
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path
from typing import Any, Dict, List
from unittest.mock import MagicMock, patch

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))


def _make_fake_sheet_rows(n: int = 473) -> List[List[str]]:
    rows = []
    for i in range(n):
        rows.append([
            f"Software Engineer {i}",
            f"Company {i % 40}",
            "Bangalore",
            "Software Developer",
            "2026-12-25",
            "0-1 yrs",
            "",
            "",
            f"https://example.com/jobs/{i}",
            "linkedin",
            "2026-12-25T07:00:00Z" if i >= n - 21 else "2026-12-10T07:00:00Z",
            "Python, SQL, Java",
            "https://drive.google.com/file/d/abc/view" if i < n - 5 else "",
            "", "", "", "", "",
        ])
    return rows


class SheetsCallCounter:
    def __init__(self, rows: List[List[str]], tab_names: List[str]):
        self.rows = rows
        self.tab_names = tab_names
        self.reads = 0
        self.writes = 0
        self.by_op: Dict[str, int] = {}

    def _inc(self, op: str, is_write: bool = False):
        self.by_op[op] = self.by_op.get(op, 0) + 1
        if is_write:
            self.writes += 1
        else:
            self.reads += 1

    def make_ws(self, title: str, is_jobs_tab: bool = False):
        ws = MagicMock()
        ws.title = title

        def _get(rng: str, **kw):
            self._inc("ws.get")
            if is_jobs_tab and rng.upper().startswith("A1:C10"):
                return [["Meta"], ["Info"], ["Job Title", "Company", "Location"]]
            if is_jobs_tab:
                return list(self.rows)
            return []

        def _row_values(idx: int):
            self._inc("ws.row_values")
            if is_jobs_tab and idx == 3:
                return ["Job Title", "Company", "Location", "Role", "Date Posted", "Experience",
                        "Min Salary", "Max Salary", "Apply URL", "Source", "Last Updated",
                        "skills/responsibilities", "Interview QnA doc",
                        "HR Name", "HR Role", "HR Email", "HR Phone", "HR LinkedIn"]
            return ["Question"]

        def _col_values(idx: int):
            self._inc("ws.col_values")
            if is_jobs_tab and idx == 9:
                return ["", "", "Apply URL"] + [r[8] for r in self.rows]
            return ["Question"]

        def _get_all_values():
            self._inc("ws.get_all_values")
            return []

        ws.get.side_effect = _get
        ws.row_values.side_effect = _row_values
        ws.col_values.side_effect = _col_values
        ws.get_all_values.side_effect = _get_all_values
        ws.batch_clear.side_effect = lambda *a, **k: self._inc("ws.batch_clear", True)
        ws.update.side_effect = lambda *a, **k: self._inc("ws.update", True)
        ws.batch_update.side_effect = lambda *a, **k: self._inc("ws.batch_update", True)
        ws.append_rows.side_effect = lambda *a, **k: self._inc("ws.append_rows", True)
        ws.freeze.side_effect = lambda *a, **k: None
        return ws

    def make_spreadsheet(self, sid: str, is_qb: bool = False):
        ss = MagicMock()
        ss.id = sid
        if is_qb:
            ws_map = {t: self.make_ws(t, False) for t in self.tab_names}
            ws_map["Coding Questions"] = self.make_ws("Coding Questions", False)
            ws_list = list(ws_map.values())
        else:
            ws_jobs = self.make_ws("Sheet1", True)
            ws_hr = self.make_ws("05_Outreach", False)
            ws_map = {"Sheet1": ws_jobs, "05_Outreach": ws_hr}
            ws_list = [ws_jobs, ws_hr]

        def _worksheet(name: str):
            self._inc("ss.worksheet")
            if name in ws_map:
                return ws_map[name]
            import gspread
            raise gspread.WorksheetNotFound(name)

        def _worksheets():
            self._inc("ss.worksheets")
            return ws_list

        def _add_worksheet(title: str, **kw):
            self._inc("ss.add_worksheet", True)
            w = self.make_ws(title, False)
            ws_map[title] = w
            ws_list.append(w)
            return w

        def _values_batch_get(ranges: List[str], **kw):
            self._inc("ss.values_batch_get")
            value_ranges = []
            for r in ranges:
                # Strip quotes and tab prefix
                tab, _, a1 = r.partition("!")
                tab_clean = tab.strip("'")
                if not a1:
                    a1 = tab_clean
                    tab_clean = "Sheet1"
                if tab_clean == "Sheet1" and a1.upper().startswith("A1:C10"):
                    vals = [["Meta"], ["Info"], ["Job Title", "Company", "Location"]]
                elif tab_clean == "Sheet1":
                    vals = list(self.rows)
                elif a1.upper().startswith("A1:A") or a1.upper().startswith("B1:B"):
                    vals = [["Question"]]
                else:
                    vals = []
                value_ranges.append({"range": r, "values": vals})
            return {"valueRanges": value_ranges}

        ss.worksheet.side_effect = _worksheet
        ss.worksheets.side_effect = _worksheets
        ss.add_worksheet.side_effect = _add_worksheet
        ss.values_batch_get.side_effect = _values_batch_get
        return ss


def bench_sheets() -> Dict[str, Any]:
    import google_sheets_sync as gs
    import interview_prep.runner as runner
    import interview_prep.question_bank_sync as qb
    import tempfile

    assess_path = ROOT / ".github" / "assessments_map.json"
    assess_map = json.loads(assess_path.read_text(encoding="utf-8"))
    tabs = sorted({
        qb.sanitize_tab_name(qb.normalize_topic(str(q.get("topic") or ""), str(q.get("q") or ""), str(v.get("title") or "")))
        for v in assess_map.values() if isinstance(v, dict)
        for q in (v.get("questions") or [])
    })
    rows = _make_fake_sheet_rows(473)
    counter = SheetsCallCounter(rows, tabs)
    sids = ["SHEET_1", "SHEET_2", "SHEET_3"]
    spreadsheets = {sid: counter.make_spreadsheet(sid, False) for sid in sids}
    spreadsheets["QB_SHEET"] = counter.make_spreadsheet("QB_SHEET", True)

    fake_gc = MagicMock()
    def _open_by_key(sid: str):
        counter._inc("gc.open_by_key")
        return spreadsheets[sid]
    fake_gc.open_by_key.side_effect = _open_by_key

    incoming_jobs = [
        {
            "title": f"New Fresher Engineer {i}",
            "company": f"Acme {i}",
            "location": "Pune",
            "tech_category": "Software Developer",
            "date_posted": "2026-12-25",
            "experience_range": "0-1 yrs",
            "apply_url": f"https://example.com/new-job-{i}",
            "site": "linkedin",
            "llm_verified": True,
            "is_fresher_eligible": True,
            "required_skills": "Python, SQL",
            "skills_requirements": "Python, SQL",
            "interview_doc_url": f"https://drive.google.com/file/d/new{i}/view",
        }
        for i in range(5)
    ]

    with tempfile.TemporaryDirectory() as tmpdir:
        tmp = Path(tmpdir)
        cred_file = tmp / "creds.json"
        cred_file.write_text('{"type":"service_account"}', encoding="utf-8")
        # Copy assessments_map for QB test
        (tmp / "assessments_map.json").write_text(json.dumps(assess_map), encoding="utf-8")
        (tmp / "job_sheets_map.json").write_text("{}", encoding="utf-8")

        fake_creds_mod = MagicMock()
        fake_creds_mod.Credentials.from_service_account_file.return_value = MagicMock()

        env_patches = {
            "GOOGLE_SERVICE_ACCOUNT_FILE": str(cred_file),
            "GOOGLE_SPREADSHEET_ID": ",".join(sids),
            "GOOGLE_SPREADSHEET_ID_2": "",
            "GOOGLE_SPREADSHEET_ID_3": "",
            "GOOGLE_SHEET_ID": "",
            "GOOGLE_SHEET_ID_2": "",
            "GOOGLE_SHEET_ID_3": "",
            "QUESTION_BANK_SHEET_ID": "QB_SHEET",
        }
        with (
            patch.dict("os.environ", env_patches),
            patch.object(gs, "CREDENTIALS_FILE", str(cred_file)),
            patch("gspread.authorize", return_value=fake_gc),
            patch.dict(sys.modules, {"google.oauth2.service_account": fake_creds_mod}),
            patch("requests.post") as mock_post,
        ):
            mock_post.return_value.ok = True
            mock_post.return_value.json.return_value = {"ok": True, "sheet_id": "SH1", "sheet_url": "https://docs.google.com/1"}

            # Simulate full Run #119 sequence
            session = None
            if hasattr(gs, "__file__"):
                try:
                    from sheet_session import SheetSession
                    session = SheetSession(str(cred_file))
                except ImportError:
                    session = None

            t0 = time.perf_counter()
            if session is not None:
                gs.get_existing_sheet_job_urls(session=session)
                core_before_qb_mark = counter.reads
                gs.sync_configured_google_sheet(incoming_jobs, hr_leads=[], newly_added_out=[], session=session)
                runner.sync_interview_docs_to_sheet(incoming_jobs, credentials_path=str(cred_file), session=session)
                runner.load_jobs_from_sheet(spreadsheet_id="SHEET_1", credentials_path=str(cred_file), session=session)
                gs.get_todays_sheet_jobs(session=session)
                gs.ensure_per_job_sheets(max_hours=72, github_dir=str(tmp), session=session)
                gs.export_portal_feeds(max_hours=72, github_dir=str(tmp), session=session)
                core_reads = counter.reads
                qb.sync_question_bank(assessments_map_path=str(tmp / "assessments_map.json"), spreadsheet_id="QB_SHEET", coding_items=[])
            else:
                gs.get_existing_sheet_job_urls()
                core_before_qb_mark = counter.reads
                gs.sync_configured_google_sheet(incoming_jobs, hr_leads=[], newly_added_out=[])
                runner.sync_interview_docs_to_sheet(incoming_jobs, credentials_path=str(cred_file))
                runner.load_jobs_from_sheet(spreadsheet_id="SHEET_1", credentials_path=str(cred_file))
                gs.get_todays_sheet_jobs()
                gs.ensure_per_job_sheets(max_hours=72, github_dir=str(tmp))
                gs.export_portal_feeds(max_hours=72, github_dir=str(tmp))
                core_reads = counter.reads
                qb.sync_question_bank(assessments_map_path=str(tmp / "assessments_map.json"), spreadsheet_id="QB_SHEET", coding_items=[])
            elapsed_ms = round((time.perf_counter() - t0) * 1000, 1)

    return {
        "core_reads_excluding_qb": core_reads,
        "qb_reads": counter.reads - core_reads,
        "total_reads": counter.reads,
        "total_writes": counter.writes,
        "by_op": counter.by_op,
        "qb_tabs_count": len(tabs),
        "elapsed_ms": elapsed_ms,
    }


def bench_llm_replay() -> Dict[str, Any]:
    """
    Simulates 15 sequential LLM calls across a 12-key pool (6 OpenRouter keys returning
    100% HTTP 429, 6 Groq keys succeeding except 1 transient 429 per 15 calls), matching
    Run #119's exact failure profile — including LangChain's default max_retries=2 when unset.
    """
    import llm_verifier

    stats = {"http_calls": 0, "or_429": 0, "groq_200": 0, "groq_429": 0, "sdk_retries": 0}
    groq_counter = {"n": 0}

    class FakeChatOpenAI:
        def __init__(self, api_key="", base_url="", model="", max_retries=2, timeout=None, **kw):
            self.api_key = api_key
            self.base_url = base_url
            self.model = model
            self.max_retries = 2 if max_retries is None else max_retries

        def invoke(self, messages):
            attempts = 1 + int(self.max_retries)
            for a in range(attempts):
                stats["http_calls"] += 1
                if a > 0:
                    stats["sdk_retries"] += 1
                if "openrouter" in self.base_url:
                    stats["or_429"] += 1
                    err = Exception("Error code: 429 - Provider returned error")
                else:
                    groq_counter["n"] += 1
                    if groq_counter["n"] in (5, 19):
                        stats["groq_429"] += 1
                        err = Exception("Error code: 429 - Rate limit reached. Please try again in 2.5s.")
                    else:
                        stats["groq_200"] += 1
                        resp = MagicMock()
                        resp.content = '{"ok": true}'
                        return resp
            raise err

    env_keys = {
        **{f"OPENROUTER_API_KEY{i}": f"or-key-{i}" for i in range(1, 7)},
        **{f"GROQ_API_KEY{i}": f"gq-key-{i}" for i in range(1, 7)},
    }
    fake_lc = MagicMock()
    fake_lc.ChatOpenAI = FakeChatOpenAI

    with (
        patch.dict("os.environ", env_keys, clear=False),
        patch.dict(sys.modules, {"langchain_openai": fake_lc}),
        patch("time.sleep", return_value=None),
    ):
        llm_verifier._CACHED_LLM = None
        pool = llm_verifier.get_llm()
        # Simulate 15 calls spread across ~3 minutes (3 cooldown cycles in old code)
        now_box = [1000.0]
        orig_time = time.time
        with patch("time.time", side_effect=lambda: now_box[0]):
            for i in range(15):
                # Advance 25s per call so 65s cooldown expires ~5 times across 15 calls (matches Run #119)
                now_box[0] += 25.0
                pool.invoke([{"role": "user", "content": f"job {i}"}], max_tokens=2000)

    total_429 = stats["or_429"] + stats["groq_429"]
    return {
        **stats,
        "total_429": total_429,
        "calls_succeeded": stats["groq_200"],
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", default="", help="Write JSON snapshot to path")
    args = parser.parse_args()

    result = {
        "timestamp_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "sheets": bench_sheets(),
        "llm_replay_15_calls": bench_llm_replay(),
    }
    print(json.dumps(result, indent=2))
    if args.out:
        Path(args.out).write_text(json.dumps(result, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
