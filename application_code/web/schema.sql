CREATE TABLE IF NOT EXISTS students (
  email TEXT PRIMARY KEY,
  registered_at TEXT,
  name TEXT NOT NULL,
  phone TEXT,
  password_hash TEXT NOT NULL,
  donor TEXT,
  college TEXT,
  skills TEXT,
  stream TEXT,
  graduation_year TEXT,
  experience_type TEXT,
  location TEXT,
  trainer TEXT,
  batch TEXT
);
CREATE INDEX IF NOT EXISTS idx_students_phone ON students(phone);
CREATE INDEX IF NOT EXISTS idx_students_batch ON students(batch);
CREATE INDEX IF NOT EXISTS idx_students_donor ON students(donor);

CREATE TABLE IF NOT EXISTS faculty (
  email TEXT PRIMARY KEY,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  phone TEXT,
  subjects TEXT,
  donors TEXT,
  status TEXT DEFAULT 'Active',
  created_at TEXT
);

CREATE TABLE IF NOT EXISTS batches (
  id TEXT PRIMARY KEY,
  name TEXT UNIQUE NOT NULL,
  donor TEXT NOT NULL,
  faculty_email TEXT,
  faculty_name TEXT,
  start_date TEXT,
  status TEXT DEFAULT 'Active',
  created_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_batches_faculty ON batches(faculty_email);

CREATE TABLE IF NOT EXISTS topics (
  id TEXT PRIMARY KEY,
  subject TEXT NOT NULL,
  topic TEXT NOT NULL,
  donor TEXT,
  batch TEXT,
  faculty_email TEXT,
  faculty_name TEXT,
  status TEXT DEFAULT 'Pending',
  covered_at TEXT,
  assessment_id TEXT,
  created_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_topics_faculty ON topics(faculty_email);

CREATE TABLE IF NOT EXISTS attendance (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  att_date TEXT NOT NULL,
  batch TEXT NOT NULL,
  donor TEXT,
  faculty_email TEXT,
  student_email TEXT NOT NULL,
  student_name TEXT,
  status TEXT NOT NULL,
  marked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_att_batch_date ON attendance(batch, att_date);

CREATE TABLE IF NOT EXISTS assessments (
  id TEXT PRIMARY KEY,
  topic_id TEXT,
  subject TEXT,
  topic TEXT,
  donor TEXT,
  batch TEXT,
  faculty_email TEXT,
  faculty_name TEXT,
  title TEXT,
  questions_json TEXT,
  created_at TEXT,
  status TEXT DEFAULT 'Active'
);

CREATE TABLE IF NOT EXISTS assessment_results (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  submitted_at TEXT,
  assessment_id TEXT NOT NULL,
  assessment_type TEXT,
  title TEXT,
  topic_or_company TEXT,
  student_email TEXT NOT NULL,
  student_name TEXT,
  batch TEXT,
  donor TEXT,
  score INTEGER,
  total INTEGER,
  percentage INTEGER,
  status TEXT
);
CREATE INDEX IF NOT EXISTS idx_results_asm ON assessment_results(assessment_id);
CREATE INDEX IF NOT EXISTS idx_results_stu ON assessment_results(student_email);

CREATE TABLE IF NOT EXISTS student_applications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  applied_at TEXT,
  student_email TEXT NOT NULL,
  student_name TEXT,
  batch TEXT,
  donor TEXT,
  job_title TEXT,
  company TEXT,
  apply_url TEXT,
  proof_url TEXT,
  assessment_score TEXT,
  status TEXT
);
CREATE INDEX IF NOT EXISTS idx_apps_stu ON student_applications(student_email);

CREATE TABLE IF NOT EXISTS portal_config (
  key TEXT PRIMARY KEY,
  value_csv TEXT
);

CREATE TABLE IF NOT EXISTS batch_geofences (
  batch_name TEXT PRIMARY KEY,
  batch_id TEXT,
  donor TEXT,
  geo_enabled INTEGER DEFAULT 0,
  location_label TEXT,
  lat REAL,
  lng REAL,
  radius_m INTEGER DEFAULT 150,
  class_start_time TEXT DEFAULT '10:00',
  class_end_time TEXT DEFAULT '17:00',
  window_min INTEGER DEFAULT 60,
  active_days TEXT DEFAULT 'Mon,Tue,Wed,Thu,Fri,Sat',
  sheet_url TEXT,
  require_pin INTEGER DEFAULT 0,
  pin_secret TEXT,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS geo_offline_events (
  client_event_id TEXT PRIMARY KEY,
  user_email TEXT NOT NULL,
  batch_name TEXT NOT NULL,
  captured_at_ms INTEGER NOT NULL,
  processed_at TEXT NOT NULL,
  result_status TEXT
);

CREATE TABLE IF NOT EXISTS geo_attendance (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  att_date TEXT NOT NULL,
  batch_name TEXT NOT NULL,
  donor TEXT,
  user_email TEXT NOT NULL,
  user_name TEXT,
  role TEXT NOT NULL,
  check_in_at TEXT,
  check_in_lat REAL,
  check_in_lng REAL,
  check_in_dist_m INTEGER,
  check_in_acc_m INTEGER,
  check_out_at TEXT,
  check_out_lat REAL,
  check_out_lng REAL,
  check_out_dist_m INTEGER,
  check_out_acc_m INTEGER,
  status TEXT DEFAULT 'Absent',
  source TEXT DEFAULT 'GPS',
  updated_at TEXT,
  UNIQUE(att_date, batch_name, user_email)
);
CREATE INDEX IF NOT EXISTS idx_geo_att_batch_date ON geo_attendance(batch_name, att_date);
CREATE INDEX IF NOT EXISTS idx_geo_att_user ON geo_attendance(user_email, att_date);

CREATE TABLE IF NOT EXISTS student_devices (
  user_email TEXT PRIMARY KEY,
  bound_device_id TEXT NOT NULL,
  device_label TEXT,
  bound_at TEXT,
  last_seen_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_student_devices_device ON student_devices(bound_device_id);

CREATE TABLE IF NOT EXISTS geo_device_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  att_date TEXT NOT NULL,
  batch_name TEXT NOT NULL,
  slot TEXT NOT NULL,
  device_id TEXT NOT NULL,
  user_email TEXT NOT NULL,
  event_type TEXT NOT NULL,
  reason TEXT,
  device_label TEXT,
  created_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_geo_dev_check ON geo_device_logs(att_date, batch_name, slot, device_id);
CREATE INDEX IF NOT EXISTS idx_geo_dev_email ON geo_device_logs(user_email, att_date);

-- Phase 2: Master Admin + 2 Sub-Admins
CREATE TABLE IF NOT EXISTS admin_users (
  email TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  admin_tier TEXT NOT NULL DEFAULT 'sub',
  status TEXT DEFAULT 'Active',
  created_at TEXT
);

-- Phase 4: Daily Usage Tracker & Inactivity Alert Logs
CREATE TABLE IF NOT EXISTS user_activity_logs (
  act_date TEXT NOT NULL,
  user_email TEXT NOT NULL,
  user_name TEXT,
  role TEXT NOT NULL,
  batch_name TEXT,
  donor TEXT,
  hit_count INTEGER DEFAULT 1,
  first_seen_at TEXT,
  last_seen_at TEXT,
  PRIMARY KEY (act_date, user_email)
);
CREATE INDEX IF NOT EXISTS idx_activity_date_role ON user_activity_logs(act_date, role);
CREATE INDEX IF NOT EXISTS idx_activity_batch ON user_activity_logs(act_date, batch_name);

CREATE TABLE IF NOT EXISTS inactivity_alert_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sent_at TEXT NOT NULL,
  sent_date TEXT NOT NULL,
  recipient_email TEXT NOT NULL,
  role TEXT NOT NULL,
  days_inactive INTEGER,
  batch_name TEXT,
  sent_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_inact_alert_date ON inactivity_alert_logs(sent_date, recipient_email);

-- Phase 5: Weekly Anonymous Feedback (TRUE DB-level anonymity — zero email/name in weekly_feedback)
CREATE TABLE IF NOT EXISTS weekly_feedback_submissions (
  week_key TEXT NOT NULL,
  submission_hash TEXT NOT NULL,
  submitted_at TEXT NOT NULL,
  PRIMARY KEY (week_key, submission_hash)
);

CREATE TABLE IF NOT EXISTS weekly_feedback (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  week_key TEXT NOT NULL,
  batch_name TEXT NOT NULL,
  donor TEXT,
  faculty_email TEXT,
  faculty_name TEXT,
  q_concepts INTEGER NOT NULL,
  q_explanation INTEGER NOT NULL,
  q_practicals INTEGER NOT NULL,
  q_doubts INTEGER NOT NULL,
  q_theory_pct INTEGER NOT NULL,
  q_interview_qns INTEGER NOT NULL,
  q_on_time INTEGER NOT NULL,
  suggestions TEXT,
  submitted_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wf_batch_week ON weekly_feedback(batch_name, week_key);
CREATE INDEX IF NOT EXISTS idx_wf_faculty_week ON weekly_feedback(faculty_email, week_key);

-- Curriculum Hierarchy: Course -> Main Topic -> Subtopic (mapped to Faculty & Batch)
CREATE TABLE IF NOT EXISTS curriculum_subtopics (
  id TEXT PRIMARY KEY,
  batch_name TEXT NOT NULL,
  donor TEXT,
  course_name TEXT NOT NULL,
  main_topic TEXT NOT NULL,
  subtopic_name TEXT NOT NULL,
  faculty_email TEXT,
  faculty_name TEXT,
  status TEXT DEFAULT 'Pending',
  completion_pct TEXT,
  covered_at TEXT,
  assessment_id TEXT,
  source_row INTEGER,
  created_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_curr_batch ON curriculum_subtopics(batch_name);
CREATE INDEX IF NOT EXISTS idx_curr_faculty ON curriculum_subtopics(faculty_email);
CREATE INDEX IF NOT EXISTS idx_curr_fac_course_batch ON curriculum_subtopics(faculty_email, course_name, batch_name);
CREATE INDEX IF NOT EXISTS idx_assessments_batch ON assessments(batch);
CREATE INDEX IF NOT EXISTS idx_assessments_faculty ON assessments(faculty_email);

-- CSR Daily Batch Classroom Photo Proof (uploaded by Trainers for Donor Audits)
CREATE TABLE IF NOT EXISTS batch_daily_photos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  att_date TEXT NOT NULL,
  batch_name TEXT NOT NULL,
  donor TEXT,
  faculty_email TEXT NOT NULL,
  faculty_name TEXT,
  session_slot TEXT DEFAULT 'Full Day',
  note TEXT,
  file_id TEXT,
  file_url TEXT NOT NULL,
  folder_url TEXT,
  lat REAL,
  lng REAL,
  dist_m INTEGER,
  inside_geofence INTEGER,
  present_count INTEGER DEFAULT 0,
  total_count INTEGER DEFAULT 0,
  uploaded_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bdp_date_batch ON batch_daily_photos(att_date, batch_name);
CREATE INDEX IF NOT EXISTS idx_bdp_donor_date ON batch_daily_photos(donor, att_date);

-- Student Placement Funnel (tracks Viewed -> Prep Opened -> Assessment Taken -> Applied -> Shortlisted -> Interview -> Offered)
CREATE TABLE IF NOT EXISTS student_job_funnel (
  student_email TEXT NOT NULL,
  job_key TEXT NOT NULL,
  job_title TEXT,
  company TEXT,
  apply_url TEXT,
  stage TEXT NOT NULL DEFAULT 'Viewed',
  stage_rank INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (student_email, job_key)
);
CREATE INDEX IF NOT EXISTS idx_funnel_stu ON student_job_funnel(student_email);
