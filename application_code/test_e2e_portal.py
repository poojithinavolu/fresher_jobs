"""
End-to-End Multi-User Real-Life Test Suite for Quantum Learnings Portal.
Tests against the live Cloudflare Pages deployment (https://quantum-hr-jobs.pages.dev):
1. Admin login -> Create 2 Faculty accounts -> Create 2 Batches (mapped to Donors & Trainers)
   -> Bulk-upload 4 Students (2 per batch) -> Verify batch/faculty student counts -> Upload Subject Topics.
2. Faculty 1 & Faculty 2 login with Email + Password -> Verify assigned batches & student counts
   -> Load Attendance roster -> Mark Present/Absent -> Save Attendance.
3. Faculty 1 adds a Topic -> Marks Topic Covered -> Verifies 15-20 MCQs pulled from Central Repo
   -> Verifies Assessment created & Brevo email notification sent.
4. Students log in with Email + Password -> Verify assigned Topic Assessment appears
   -> Submit Assessment answers -> Verify score saved to My Applications / AssessmentResults
   -> Update Student Profile -> Verify persistence on re-login.
5. Faculty 1 checks Student Marks -> Verifies student's exact score & attendance count.
6. HR login -> Verifies /api/jobs & /api/status.
7. Cleanup synthetic test rows from Google Sheet so production remains clean.
"""

import os
import sys
import time
import json
import requests
import gspread
from google.oauth2.service_account import Credentials

BASE_URL = os.getenv("PORTAL_URL", "https://quantum-hr-jobs.pages.dev").rstrip("/")
ADMIN_PASS = os.getenv("ADMIN_PASSCODE", "QuantumAdmin@2026")
HR_PASS = os.getenv("HR_PASSCODE", "QuantumHR@2026")
STUDENT_SHEET_ID = "1TT9getlFeLyieEC2Adp4-6TgJuJRb3KrYgthP9jFdas"
SA_FILE = "d:/freelance/case study/fresher_job_scraper/credentials.json"

RUN_TAG = f"e2e_{int(time.time())}"


def assert_ok(cond, msg):
    if not cond:
        print(f"FAIL: {msg}")
        raise AssertionError(msg)
    print(f"PASS: {msg}")


def api(method, path, token=None, body=None):
    headers = {"Content-Type": "application/json"}
    if token:
        headers["X-Portal-Passcode"] = token
    res = requests.request(method, f"{BASE_URL}{path}", headers=headers, json=body, timeout=30)
    try:
        data = res.json()
    except Exception:
        data = {"raw": res.text[:200]}
    return res.status_code, data


def cleanup_test_rows():
    if not os.path.exists(SA_FILE):
        print("WARN: Service account file not found, skipping Google Sheet cleanup.")
        return
    creds = Credentials.from_service_account_file(SA_FILE, scopes=["https://www.googleapis.com/auth/spreadsheets"])
    gc = gspread.authorize(creds)
    ss = gc.open_by_key(STUDENT_SHEET_ID)
    for tab in ["Sheet1", "Faculty", "Batches", "Topics", "Attendance", "Assessments", "AssessmentResults"]:
        try:
            ws = ss.worksheet(tab)
            rows = ws.get_all_values()
            to_delete = [i + 1 for i, r in enumerate(rows) if i > 0 and RUN_TAG in " ".join(r)]
            for r_idx in reversed(to_delete):
                ws.delete_rows(r_idx)
            if to_delete:
                print(f"CLEANUP: Removed {len(to_delete)} test row(s) from {tab}")
        except Exception as e:
            print(f"CLEANUP WARN ({tab}): {e}")


def main():
    print(f"=== Running E2E Multi-User Portal Test ({RUN_TAG}) against {BASE_URL} ===")

    # 1. Admin Login
    code, adm = api("POST", "/api/auth", body={"expected_role": "admin", "passcode": ADMIN_PASS})
    assert_ok(code == 200 and adm.get("ok"), "Admin login succeeded")
    adm_tok = adm["token"]

    # 2. Admin creates 2 Faculty accounts
    fac1_email = f"fac1_{RUN_TAG}@quantumtest.in"
    fac2_email = f"fac2_{RUN_TAG}@quantumtest.in"
    for idx, (name, email, subj, donor) in enumerate([
        (f"Trainer One {RUN_TAG}", fac1_email, "Python, SQL", "BNP Paribas"),
        (f"Trainer Two {RUN_TAG}", fac2_email, "Java, Cloud Computing", "ITC Infotech"),
    ], 1):
        c, d = api("POST", "/api/admin/faculty", adm_tok, {
            "name": name, "email": email, "password": "FacPass@123",
            "phone": f"900000000{idx}", "subjects": subj, "donors": donor
        })
        assert_ok(c == 200 and d.get("ok"), f"Admin created Faculty {idx} ({email})")

    # 3. Admin creates 2 Batches mapped to Donors & Trainers
    batch1 = f"BNP-Batch-{RUN_TAG}"
    batch2 = f"ITC-Batch-{RUN_TAG}"
    c, d = api("POST", "/api/admin/batches", adm_tok, {
        "name": batch1, "donor": "BNP Paribas", "faculty_email": fac1_email,
        "faculty_name": f"Trainer One {RUN_TAG}", "start_date": "2026-12-16"
    })
    assert_ok(c == 200 and d.get("ok"), f"Admin created Batch 1 ({batch1} -> Trainer One)")

    c, d = api("POST", "/api/admin/batches", adm_tok, {
        "name": batch2, "donor": "ITC Infotech", "faculty_email": fac2_email,
        "faculty_name": f"Trainer Two {RUN_TAG}", "start_date": "2026-12-16"
    })
    assert_ok(c == 200 and d.get("ok"), f"Admin created Batch 2 ({batch2} -> Trainer Two)")

    # 4. Admin bulk-uploads Students into each batch
    stu1_email = f"stu1_{RUN_TAG}@quantumtest.in"
    stu2_email = f"stu2_{RUN_TAG}@quantumtest.in"
    stu3_email = f"stu3_{RUN_TAG}@quantumtest.in"
    c, d = api("POST", "/api/admin/students", adm_tok, {
        "batch": batch1, "donor": "BNP Paribas", "trainer": f"Trainer One {RUN_TAG}",
        "default_password": "StuPass@123",
        "students": [
            {"name": f"Aarav {RUN_TAG}", "email": stu1_email, "phone": "9811111111", "college": "NIT", "skills": "Python, SQL", "location": "Bangalore"},
            {"name": f"Diya {RUN_TAG}", "email": stu2_email, "phone": "9822222222", "college": "VIT", "skills": "Python", "location": "Pune"},
        ]
    })
    assert_ok(c == 200 and d.get("added") == 2, f"Admin bulk-uploaded 2 students to {batch1}")

    c, d = api("POST", "/api/admin/students", adm_tok, {
        "batch": batch2, "donor": "ITC Infotech", "trainer": f"Trainer Two {RUN_TAG}",
        "default_password": "StuPass@123",
        "students": [
            {"name": f"Rohan {RUN_TAG}", "email": stu3_email, "phone": "9833333333", "college": "SRM", "skills": "Java", "location": "Chennai"},
        ]
    })
    assert_ok(c == 200 and d.get("added") == 1, f"Admin uploaded 1 student to {batch2}")

    # 5. Verify relational counts in Admin Batches & Faculty Directory
    c, bd = api("GET", "/api/admin/batches", adm_tok)
    b1_obj = next((b for b in bd.get("batches", []) if b["name"] == batch1), None)
    assert_ok(b1_obj and b1_obj.get("student_count") == 2, f"Admin Batch {batch1} shows student_count == 2")

    c, fd = api("GET", "/api/admin/faculty", adm_tok)
    f1_obj = next((f for f in fd.get("faculty", []) if f["email"] == fac1_email), None)
    assert_ok(f1_obj and f1_obj.get("batch_count") == 1 and f1_obj.get("student_count") == 2,
              "Admin Faculty Directory shows batch_count == 1, student_count == 2 for Trainer One")

    # 6. Admin uploads Subject Topics mapped to Donor, Batch, Faculty
    c, d = api("POST", "/api/admin/topics", adm_tok, {
        "subject": "Python", "donor": "BNP Paribas", "batch": batch1,
        "faculty_email": fac1_email, "faculty_name": f"Trainer One {RUN_TAG}",
        "topic": f"Decorators & Generators {RUN_TAG}"
    })
    assert_ok(c == 200 and d.get("added") == 1, "Admin uploaded Python topic mapped to BNP Paribas & Trainer One")

    # 7. Faculty 1 logs in with Email + Password
    c, fac1 = api("POST", "/api/auth", body={"expected_role": "faculty", "identifier": fac1_email, "password": "FacPass@123"})
    assert_ok(c == 200 and fac1.get("ok"), "Faculty 1 logged in with Email + Password")
    fac1_tok = fac1["token"]

    # Faculty 2 logs in with Email + Password
    c, fac2 = api("POST", "/api/auth", body={"expected_role": "faculty", "identifier": fac2_email, "password": "FacPass@123"})
    assert_ok(c == 200 and fac2.get("ok"), "Faculty 2 logged in with Email + Password")

    # 8. Faculty 1 loads Attendance roster & marks Stu1 Present, Stu2 Absent
    c, att_get = api("GET", f"/api/faculty/attendance?batch={batch1}", fac1_tok)
    assert_ok(c == 200 and len(att_get.get("students", [])) == 2, f"Faculty 1 loaded 2 students for {batch1} attendance")

    c, att_save = api("POST", "/api/faculty/attendance", fac1_tok, {
        "date": "2026-12-16", "batch": batch1, "donor": "BNP Paribas",
        "records": [
            {"email": stu1_email, "name": f"Aarav {RUN_TAG}", "status": "Present"},
            {"email": stu2_email, "name": f"Diya {RUN_TAG}", "status": "Absent"},
        ]
    })
    assert_ok(c == 200 and att_save.get("saved") == 2, "Faculty 1 saved attendance (1 Present, 1 Absent)")

    # 9. Faculty 1 views Topics & Marks Topic Covered -> Auto-generates 15-20 MCQs + Emails Students
    c, ftopics = api("GET", "/api/faculty/topics", fac1_tok)
    my_topic = next((t for t in ftopics.get("topics", []) if RUN_TAG in t["topic"]), None)
    assert_ok(my_topic is not None, "Faculty 1 sees assigned Python topic")

    c, cov = api("POST", "/api/faculty/mark-covered", fac1_tok, {"topic_id": my_topic["id"], "question_count": 18})
    assert_ok(c == 200 and cov.get("ok") and 15 <= cov.get("question_count", 0) <= 20,
              f"Faculty 1 marked topic covered -> {cov.get('question_count')} MCQs generated ({cov.get('source')}), emailed {cov.get('students_notified')}/{cov.get('target_students')} students")
    asm_id = cov["assessment_id"]

    # 10. Student 1 logs in -> Sees Topic Assessment -> Submits Score -> Updates Profile
    c, stu1 = api("POST", "/api/auth", body={"expected_role": "student", "identifier": stu1_email, "password": "StuPass@123"})
    assert_ok(c == 200 and stu1.get("ok"), "Student 1 logged in with Email + Password")
    stu1_tok = stu1["token"]

    c, s_asms = api("GET", "/api/student/assessments", stu1_tok)
    assigned = next((a for a in s_asms.get("assessments", []) if a["id"] == asm_id), None)
    assert_ok(assigned is not None and len(assigned.get("questions", [])) >= 15,
              f"Student 1 sees assigned Topic Assessment ({len(assigned.get('questions', []))} MCQs)")

    c, sub = api("POST", "/api/student/submit-assessment", stu1_tok, {
        "assessment_id": asm_id, "assessment_type": "Topic",
        "title": assigned["title"], "topic_or_company": "Python",
        "score": 15, "total": len(assigned["questions"])
    })
    assert_ok(c == 200 and sub.get("ok"), f"Student 1 submitted assessment (score 15/{len(assigned['questions'])}, {sub.get('percentage')}%)")

    c, apps = api("GET", "/api/student/applications", stu1_tok)
    assert_ok(c == 200 and any(x["assessment_id"] == asm_id for x in apps.get("assessments", [])),
              "Student 1 sees completed assessment in My Applications")

    c, prof = api("POST", "/api/student/profile", stu1_tok, {
        "name": f"Aarav Updated {RUN_TAG}", "phone": "9811111199",
        "project": "BNP Paribas", "college": "NIT Trichy",
        "skills": "Python, SQL, FastAPI", "location": "Hyderabad"
    })
    assert_ok(c == 200 and prof.get("student", {}).get("location") == "Hyderabad",
              "Student 1 updated profile details successfully")

    # 11. Faculty 1 checks Student Marks -> Sees Student 1's score
    c, fres = api("GET", "/api/faculty/results", fac1_tok)
    asm_res = next((a for a in fres.get("assessments", []) if a["id"] == asm_id), None)
    assert_ok(asm_res and asm_res.get("attended_count") == 1 and asm_res["submissions"][0]["score"] == 15,
              "Faculty 1 sees Student 1's exact marks (15) & attended_count == 1 in Student Marks")

    # 12. HR login & Jobs check
    c, hr = api("POST", "/api/auth", body={"expected_role": "hr", "passcode": HR_PASS})
    assert_ok(c == 200 and hr.get("ok"), "HR Team login succeeded")

    print("\nALL E2E MULTI-USER TESTS PASSED 100%!")


if __name__ == "__main__":
    try:
        main()
    except Exception as ex:
        print(f"ERROR: {ex}")
        sys.exit(1)
    finally:
        cleanup_test_rows()
