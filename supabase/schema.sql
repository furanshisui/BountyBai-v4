-- BountyBai tables for Supabase. Paste this whole file into the SQL Editor and click Run.
-- Use a new Supabase project, so older tables with the same names do not get in the way.
DO $$ BEGIN
  IF to_regclass('public.users') IS NOT NULL AND to_regclass('public.schema_version') IS NULL THEN
    RAISE EXCEPTION 'This project already has a different users table. Use a new Supabase project.';
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS users (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password TEXT,
  role TEXT NOT NULL CHECK (role IN ('employee', 'employer', 'admin')),
  education TEXT NOT NULL,
  location TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected')),
  bio TEXT NOT NULL DEFAULT '',
  skills TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  suspended SMALLINT NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS verification_ids (
  user_id BIGINT PRIMARY KEY REFERENCES users(id),
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  content BYTEA NOT NULL,
  submission_id TEXT
);

CREATE TABLE IF NOT EXISTS admin_logins (
  user_id BIGINT PRIMARY KEY REFERENCES users(id),
  username TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id),
  expires_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS login_attempts (
  email TEXT PRIMARY KEY,
  failures INTEGER NOT NULL,
  expires_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS jobs (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  employer_id BIGINT NOT NULL REFERENCES users(id),
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  location TEXT NOT NULL,
  pay_type TEXT NOT NULL CHECK (pay_type IN ('daily', 'package')),
  pay NUMERIC(9, 2) NOT NULL CHECK (pay > 0),
  description TEXT NOT NULL,
  schedule TEXT NOT NULL,
  created_at TEXT NOT NULL,
  publish_key TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  workers_needed INTEGER NOT NULL DEFAULT 50 CHECK (workers_needed BETWEEN 1 AND 50),
  start_date TEXT,
  deadline TEXT,
  removed SMALLINT NOT NULL DEFAULT 0,
  UNIQUE (employer_id, publish_key)
);

CREATE TABLE IF NOT EXISTS job_places (
  job_id BIGINT PRIMARY KEY REFERENCES jobs(id),
  place_name TEXT NOT NULL,
  barangay TEXT NOT NULL,
  purok TEXT NOT NULL,
  latitude DOUBLE PRECISION NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude DOUBLE PRECISION NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  pin_type TEXT NOT NULL CHECK (pin_type IN ('landmark', 'barangay', 'pin'))
);

CREATE TABLE IF NOT EXISTS applications (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  job_id BIGINT NOT NULL REFERENCES jobs(id),
  employee_id BIGINT NOT NULL REFERENCES users(id),
  message TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'accepted', 'declined', 'completed', 'withdrawn', 'fired')),
  created_at TEXT NOT NULL,
  UNIQUE (job_id, employee_id)
);

CREATE TABLE IF NOT EXISTS application_messages (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  application_id BIGINT NOT NULL REFERENCES applications(id),
  sender_id BIGINT NOT NULL REFERENCES users(id),
  body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 1000),
  message_key TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (application_id, sender_id, message_key)
);

CREATE TABLE IF NOT EXISTS reviews (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  application_id BIGINT NOT NULL REFERENCES applications(id),
  author_id BIGINT NOT NULL REFERENCES users(id),
  recipient_id BIGINT NOT NULL REFERENCES users(id),
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment TEXT NOT NULL,
  job_rating INTEGER CHECK (job_rating BETWEEN 1 AND 5),
  job_comment TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (application_id, author_id)
);

CREATE TABLE IF NOT EXISTS password_resets (
  user_id BIGINT PRIMARY KEY REFERENCES users(id),
  code_hash TEXT NOT NULL,
  expires_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS reports (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  reporter_id BIGINT NOT NULL REFERENCES users(id),
  target_type TEXT NOT NULL CHECK (target_type IN ('job', 'user', 'message')),
  target_id BIGINT NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'resolved')),
  created_at TEXT NOT NULL,
  UNIQUE (reporter_id, target_type, target_id)
);

CREATE TABLE IF NOT EXISTS blocks (
  blocker_id BIGINT NOT NULL REFERENCES users(id),
  blocked_id BIGINT NOT NULL REFERENCES users(id),
  PRIMARY KEY (blocker_id, blocked_id)
);

CREATE INDEX IF NOT EXISTS reviews_recipient ON reviews(recipient_id);
CREATE INDEX IF NOT EXISTS applications_employee ON applications(employee_id);
CREATE INDEX IF NOT EXISTS application_messages_history ON application_messages(application_id, id);
CREATE INDEX IF NOT EXISTS jobs_employer ON jobs(employer_id);

CREATE TABLE IF NOT EXISTS schema_version (version INTEGER PRIMARY KEY);
INSERT INTO schema_version (version) VALUES (6) ON CONFLICT DO NOTHING;

-- Block Supabase's public Data API. With row level security on and no policies,
-- only the server's database connection can read or change these tables.
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE verification_ids ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_logins ENABLE ROW LEVEL SECURITY;
ALTER TABLE sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE login_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE job_places ENABLE ROW LEVEL SECURITY;
ALTER TABLE applications ENABLE ROW LEVEL SECURITY;
ALTER TABLE application_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE password_resets ENABLE ROW LEVEL SECURITY;
ALTER TABLE reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE blocks ENABLE ROW LEVEL SECURITY;
ALTER TABLE schema_version ENABLE ROW LEVEL SECURITY;

SELECT version AS schema_version FROM schema_version;
