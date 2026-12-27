"""
Per-run Google Sheets session cache & batched read helper.

Eliminates redundant `gspread.authorize()`, `open_by_key()`, duplicate header
scans, and repeated full-sheet `Sheet1!A4:R` reads within a single scraper run,
while keeping every caller 100% backward-compatible when `session=None`.
"""
from __future__ import annotations

import os
import time
from typing import Any, Dict, List, Optional, Tuple


def retry_sheets_call(fn, label: str = "Sheets API", max_attempts: int = 4):
    """Retries transient Google Sheets 429/500/503 quota errors with backoff."""
    waits = (15, 30, 65)
    for attempt in range(1, max_attempts + 1):
        try:
            return fn()
        except Exception as exc:
            msg = str(exc)
            transient = (
                "429" in msg
                or "Quota exceeded" in msg
                or "503" in msg
                or "500" in msg
            )
            if attempt < max_attempts and transient:
                wait_s = waits[min(attempt - 1, len(waits) - 1)]
                print(
                    f"[!] {label}: transient error (attempt {attempt}/{max_attempts}): "
                    f"{exc}. Retrying in {wait_s}s..."
                )
                time.sleep(wait_s)
                continue
            raise


def _detect_header_row(rows_a1_c10: List[List[Any]]) -> Optional[int]:
    for row_number, values in enumerate(rows_a1_c10 or [], start=1):
        normalized = [str(v).strip().casefold() for v in values]
        if normalized[:3] == ["job title", "company", "location"]:
            return row_number
    return None


class SheetSession:
    """Caches gspread client, Spreadsheet handles, jobs worksheet, header row, and rows for one run."""

    def __init__(self, credentials_path: Optional[str] = None):
        self.credentials_path = credentials_path
        self._client: Any = None
        self._spreadsheets: Dict[str, Any] = {}
        self._jobs_ws: Dict[str, Tuple[Any, int]] = {}
        self._jobs_rows: Dict[str, List[List[Any]]] = {}
        self._hr_ws: Dict[str, Any] = {}

    def _resolve_creds(self) -> str:
        path = self.credentials_path or os.getenv("GOOGLE_SERVICE_ACCOUNT_FILE") or "credentials.json"
        if not os.path.isabs(path):
            path = os.path.join(os.path.dirname(os.path.abspath(__file__)), path)
        return path

    def get_client(self) -> Any:
        if self._client is not None:
            return self._client
        import gspread
        from google.oauth2.service_account import Credentials

        cred_path = self._resolve_creds()
        scopes = [
            "https://www.googleapis.com/auth/spreadsheets",
            "https://www.googleapis.com/auth/drive",
        ]
        creds = Credentials.from_service_account_file(cred_path, scopes=scopes)
        self._client = gspread.authorize(creds)
        return self._client

    def open_spreadsheet(self, spreadsheet_id: str) -> Any:
        if spreadsheet_id in self._spreadsheets:
            return self._spreadsheets[spreadsheet_id]
        client = self.get_client()
        ss = retry_sheets_call(lambda: client.open_by_key(spreadsheet_id), f"open_by_key({spreadsheet_id[:8]})")
        self._spreadsheets[spreadsheet_id] = ss
        return ss

    def get_jobs_sheet_and_rows(self, spreadsheet_id: str) -> Tuple[Any, int, List[List[Any]]]:
        """Returns (worksheet, header_row, data_rows_A_to_R), reading Sheet1 once per run."""
        if spreadsheet_id in self._jobs_ws and spreadsheet_id in self._jobs_rows:
            ws, hdr = self._jobs_ws[spreadsheet_id]
            return ws, hdr, self._jobs_rows[spreadsheet_id]

        import gspread

        ss = self.open_spreadsheet(spreadsheet_id)
        preferred_name = os.getenv("GOOGLE_JOBS_WORKSHEET", "02_Jobs")
        try:
            ws = retry_sheets_call(lambda: ss.worksheet(preferred_name), f"worksheet({preferred_name})")
        except gspread.WorksheetNotFound:
            ws = None

        hdr: Optional[int] = None
        rows: List[List[Any]] = []
        if ws is not None:
            # ONE batched read for header + header row + data rows (A1:R)
            if hasattr(ss, "values_batch_get"):
                res = retry_sheets_call(
                    lambda: ss.values_batch_get([f"'{ws.title}'!A1:C10", f"'{ws.title}'!A4:R"]),
                    f"batch_get({ws.title})",
                )
                vrs = (res or {}).get("valueRanges") or []
                hdr_vals = vrs[0].get("values", []) if len(vrs) > 0 else []
                data_vals = vrs[1].get("values", []) if len(vrs) > 1 else []
                hdr = _detect_header_row(hdr_vals)
                if hdr == 3:
                    rows = data_vals
                elif hdr is not None:
                    rows = retry_sheets_call(
                        lambda: ws.get(f"A{hdr + 1}:R"),
                        f"get({ws.title}!A{hdr + 1}:R)",
                    )
            else:
                hdr_vals = ws.get("A1:C10")
                hdr = _detect_header_row(hdr_vals)
                if hdr is not None:
                    rows = ws.get(f"A{hdr + 1}:R")

        if ws is None or hdr is None:
            all_ws = retry_sheets_call(lambda: ss.worksheets(), "worksheets()")
            for cand in all_ws:
                if ws is not None and cand is ws:
                    continue
                vals = cand.get("A1:C10")
                found_hdr = _detect_header_row(vals)
                if found_hdr is not None:
                    ws = cand
                    hdr = found_hdr
                    rows = cand.get(f"A{hdr + 1}:R")
                    break

        if ws is None:
            ws = ss.add_worksheet(title=preferred_name, rows=1000, cols=18)
            hdr = 3
            rows = []
        elif hdr is None:
            hdr = 3
            rows = []

        self._jobs_ws[spreadsheet_id] = (ws, hdr)
        self._jobs_rows[spreadsheet_id] = rows
        return ws, hdr, rows

    def set_jobs_rows(self, spreadsheet_id: str, rows: List[List[Any]]) -> None:
        self._jobs_rows[spreadsheet_id] = list(rows)

    def patch_doc_url(self, spreadsheet_id: str, row_offset: int, doc_url: str) -> None:
        rows = self._jobs_rows.get(spreadsheet_id)
        if rows is None or row_offset < 0 or row_offset >= len(rows):
            return
        row = list(rows[row_offset])
        while len(row) < 13:
            row.append("")
        row[12] = doc_url
        rows[row_offset] = row
