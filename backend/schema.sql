CREATE TABLE IF NOT EXISTS users (
  id VARCHAR(255) PRIMARY KEY,
  name VARCHAR(255) NOT NULL,
  email VARCHAR(255) UNIQUE NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  role VARCHAR(50) DEFAULT 'student',
  avatar_url TEXT,
  google_id VARCHAR(255),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS submissions (
  id VARCHAR(255) PRIMARY KEY,
  exam_id VARCHAR(255),
  exam_title VARCHAR(255),
  candidate_name VARCHAR(255),
  candidate_email VARCHAR(255),
  status VARCHAR(50),
  score INT,
  max_score INT,
  integrity_score INT,
  violations JSON,
  ai_reports JSON,
  screen_captures JSON,
  answers JSON,
  started_at VARCHAR(255),
  submitted_at VARCHAR(255)
);

CREATE TABLE IF NOT EXISTS exams (
  id VARCHAR(255) PRIMARY KEY,
  title VARCHAR(255),
  description TEXT,
  subject VARCHAR(255),
  department VARCHAR(255),
  year VARCHAR(255),
  duration_minutes INT,
  integrity_threshold INT,
  require_camera BOOLEAN,
  lockdown_browsing BOOLEAN,
  entry_password VARCHAR(255),
  admin_exit_password VARCHAR(255),
  allowed_ips JSON,
  shuffle_questions BOOLEAN,
  questions JSON,
  created_at VARCHAR(255),
  author VARCHAR(255),
  target_classes JSON,
  start_time VARCHAR(255)
);

CREATE TABLE IF NOT EXISTS classes (
  id VARCHAR(255) PRIMARY KEY,
  name VARCHAR(255),
  department VARCHAR(255),
  year VARCHAR(255),
  students JSON,
  target_departments JSON,
  target_years JSON
);

CREATE TABLE IF NOT EXISTS attendance (
  id VARCHAR(255) PRIMARY KEY,
  class_id VARCHAR(255),
  student_email VARCHAR(255),
  date VARCHAR(255),
  period INT,
  status VARCHAR(50)
);

CREATE TABLE IF NOT EXISTS grades (
  id VARCHAR(255) PRIMARY KEY,
  exam_id VARCHAR(255),
  class_id VARCHAR(255),
  student_email VARCHAR(255),
  marks INT,
  grade VARCHAR(10),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS notices (
  id VARCHAR(255) PRIMARY KEY,
  title VARCHAR(255),
  content TEXT,
  author VARCHAR(255),
  department VARCHAR(255),
  year VARCHAR(255),
  priority VARCHAR(50),
  date VARCHAR(255),
  target_classes JSON
);

CREATE TABLE IF NOT EXISTS tasks (
  id VARCHAR(255) PRIMARY KEY,
  title VARCHAR(255),
  description TEXT,
  deadline VARCHAR(255),
  type VARCHAR(50),
  department VARCHAR(255),
  year VARCHAR(255),
  target_classes JSON,
  target_years JSON,
  target_departments JSON,
  filename VARCHAR(255),
  file_url LONGTEXT,
  created_by VARCHAR(255),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS task_submissions (
  id VARCHAR(255) PRIMARY KEY,
  task_id VARCHAR(255),
  student_name VARCHAR(255),
  student_email VARCHAR(255),
  filename VARCHAR(255),
  file_url LONGTEXT,
  status VARCHAR(50),
  submitted_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS course_folders (
  id VARCHAR(255) PRIMARY KEY,
  name VARCHAR(255),
  target_departments JSON,
  target_years JSON,
  target_classes JSON,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS notes (
  id VARCHAR(255) PRIMARY KEY,
  title VARCHAR(255),
  description TEXT,
  course_folder_id VARCHAR(255),
  target_departments JSON,
  target_years JSON,
  target_classes JSON,
  filename VARCHAR(255),
  upload_date TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  uploaded_by VARCHAR(255),
  size_bytes INT,
  file_data LONGTEXT
);

CREATE TABLE IF NOT EXISTS interview_sessions (
  id VARCHAR(255) PRIMARY KEY,
  user_email VARCHAR(255) NOT NULL,
  user_role VARCHAR(50) DEFAULT 'student',
  round_type VARCHAR(50) NOT NULL,
  role VARCHAR(128) NOT NULL,
  company VARCHAR(128) NOT NULL,
  score INT NOT NULL,
  transcript JSON,
  feedback JSON,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS exam_autosaves (
  id VARCHAR(255) PRIMARY KEY,
  exam_id VARCHAR(255) NOT NULL,
  candidate_email VARCHAR(255) NOT NULL,
  candidate_name VARCHAR(255) NOT NULL,
  answers JSON,
  violations JSON,
  ai_reports JSON,
  integrity_score INT,
  time_left_seconds INT,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY unique_attempt (exam_id, candidate_email)
);

ALTER TABLE users ADD COLUMN approved BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE exams ADD COLUMN kind VARCHAR(16) DEFAULT 'exam';

ALTER TABLE exams ADD COLUMN owner_id VARCHAR(255);

ALTER TABLE exams ADD COLUMN archived BOOLEAN DEFAULT false;

ALTER TABLE exams ADD COLUMN target_classes JSON;

ALTER TABLE exams ADD COLUMN start_time VARCHAR(255);

ALTER TABLE submissions ADD COLUMN feedback TEXT;

CREATE INDEX results_by_candidate ON submissions(candidate_email,submitted_at);

CREATE INDEX results_by_exam ON submissions(exam_id,submitted_at);

CREATE INDEX assignment_owner ON task_submissions(student_email,task_id);

CREATE INDEX attendance_owner ON attendance(student_email,date);

CREATE INDEX by_owner ON exams(owner_id,archived,created_at);

CREATE INDEX exam_list ON exams(archived,created_at);

CREATE TABLE IF NOT EXISTS sessions (digest CHAR(64) PRIMARY KEY,user_id VARCHAR(255) NOT NULL,expires DATETIME,INDEX(expires),INDEX(user_id));

CREATE TABLE IF NOT EXISTS academic_events (id VARCHAR(64) PRIMARY KEY,title VARCHAR(255),date VARCHAR(32),description TEXT,INDEX(date));

CREATE TABLE IF NOT EXISTS attempts (id CHAR(36) PRIMARY KEY, exam_id VARCHAR(255), user_id VARCHAR(255),started BIGINT,deadline BIGINT,answers JSON,finished BOOLEAN DEFAULT false, UNIQUE(exam_id,user_id),INDEX(finished,deadline));

UPDATE exams SET archived=1 WHERE owner_id IS NULL AND created_at='2026-06-18' AND (id,title) IN (('exam-js-core','JavaScript System Programming & Algorithms'),('exam-py-algo','Python Language Structures & Dynamic Algorithms'),('exam-sample-polyglot','★ Sample Practical Coding Exam ★'));

CREATE TABLE IF NOT EXISTS google_identities (
  subject VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  user_id VARCHAR(255) NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS google_challenges (
  digest CHAR(64) PRIMARY KEY,
  expires DATETIME NOT NULL,
  INDEX(expires)
);

CREATE TABLE IF NOT EXISTS auth_limits (
  bucket CHAR(64) PRIMARY KEY,
  hits INT NOT NULL,
  expires BIGINT NOT NULL,
  INDEX(expires)
);

CREATE TABLE IF NOT EXISTS class_members (
  class_id VARCHAR(255) NOT NULL,
  email VARCHAR(254) NOT NULL,
  PRIMARY KEY (class_id,email),
  INDEX class_members_by_email (email,class_id)
);

INSERT INTO class_members(class_id,email)
SELECT DISTINCT c.id, LOWER(TRIM(entry.email))
FROM classes c
JOIN JSON_TABLE(COALESCE(c.students, '[]'), '$[*]'
    COLUMNS (email VARCHAR(254) PATH '$.email' NULL ON EMPTY NULL ON ERROR)) entry ON TRUE
WHERE entry.email IS NOT NULL AND TRIM(entry.email) <> ''
ON DUPLICATE KEY UPDATE class_id=class_members.class_id;

CREATE INDEX attendance_roll ON attendance(class_id,date,period);

ALTER TABLE exams ADD COLUMN publication_state VARCHAR(12) NOT NULL DEFAULT 'published';

ALTER TABLE exams ADD COLUMN pass_percent TINYINT UNSIGNED NOT NULL DEFAULT 60;

ALTER TABLE exams ADD COLUMN revised_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP;

ALTER TABLE attempts ADD COLUMN review_flags JSON;

CREATE TABLE IF NOT EXISTS assessment_questions (
  id CHAR(36) PRIMARY KEY,
  exam_id VARCHAR(255) NOT NULL,
  position SMALLINT UNSIGNED NOT NULL,
  response_type VARCHAR(16) NOT NULL,
  prompt TEXT NOT NULL,
  points SMALLINT UNSIGNED NOT NULL,
  difficulty VARCHAR(16) NOT NULL,
  category VARCHAR(120) NOT NULL,
  scoring VARCHAR(12) NOT NULL,
  penalty SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY assessment_question_order (exam_id,position),
  CONSTRAINT assessment_question_exam FOREIGN KEY (exam_id) REFERENCES exams(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS assessment_options (
  question_id CHAR(36) NOT NULL,
  position SMALLINT UNSIGNED NOT NULL,
  label VARCHAR(200) NOT NULL,
  PRIMARY KEY (question_id,position),
  CONSTRAINT assessment_option_question FOREIGN KEY (question_id) REFERENCES assessment_questions(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS assessment_answer_keys (
  question_id CHAR(36) PRIMARY KEY,
  option_indexes JSON,
  exact_text VARCHAR(200),
  CONSTRAINT assessment_key_question FOREIGN KEY (question_id) REFERENCES assessment_questions(id) ON DELETE CASCADE
);

ALTER TABLE attempts ADD COLUMN answer_revision INT UNSIGNED NOT NULL DEFAULT 0;
