-- On the new laptop, open Wampserver's phpMyAdmin, select MySQL or MariaDB,
-- and paste this entire script into the server's SQL tab.
-- For MySQL 8.0.16 or newer, or MariaDB 10.6 or newer.
-- This installs the schema. BountyBai creates sample listings on first start.
-- Run this again to upgrade an existing BountyBai database to schema version 6.
CREATE DATABASE IF NOT EXISTS bountybai
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

USE bountybai;

CREATE TABLE IF NOT EXISTS users (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(80) NOT NULL,
  email VARCHAR(254) COLLATE utf8mb4_bin NOT NULL UNIQUE,
  password VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin,
  role ENUM('employee', 'employer', 'admin') NOT NULL,
  education VARCHAR(80) NOT NULL,
  location VARCHAR(80) NOT NULL,
  status ENUM('pending', 'approved', 'rejected') NOT NULL,
  created_at VARCHAR(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS verification_ids (
  user_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  mime ENUM('image/jpeg', 'image/png', 'application/pdf') NOT NULL,
  content MEDIUMBLOB NOT NULL,
  submission_id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
  CONSTRAINT verification_ids_content_size CHECK (OCTET_LENGTH(content) BETWEEN 1 AND 3145728),
  CONSTRAINT verification_ids_submission CHECK (submission_id REGEXP '^[0-9a-f]{32}$'),
  FOREIGN KEY (user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS sessions (
  token CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
  user_id BIGINT UNSIGNED NOT NULL,
  expires_at BIGINT UNSIGNED NOT NULL,
  INDEX sessions_user (user_id),
  INDEX sessions_expiration (expires_at),
  FOREIGN KEY (user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS login_attempts (
  email VARCHAR(254) COLLATE utf8mb4_bin NOT NULL PRIMARY KEY,
  failures INT UNSIGNED NOT NULL,
  expires_at BIGINT UNSIGNED NOT NULL,
  INDEX login_attempts_expiration (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS jobs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  employer_id BIGINT UNSIGNED NOT NULL,
  title VARCHAR(80) NOT NULL,
  category VARCHAR(80) NOT NULL,
  location VARCHAR(80) NOT NULL,
  pay_type ENUM('daily', 'package') NOT NULL,
  pay DECIMAL(9, 2) NOT NULL,
  description TEXT NOT NULL,
  schedule VARCHAR(100) NOT NULL,
  created_at VARCHAR(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  publish_key VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin,
  UNIQUE KEY jobs_publish (employer_id, publish_key),
  INDEX jobs_location_date (location, created_at DESC, id DESC),
  CONSTRAINT jobs_pay_range CHECK (pay > 0 AND pay <= 1000000),
  FOREIGN KEY (employer_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS applications (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  job_id BIGINT UNSIGNED NOT NULL,
  employee_id BIGINT UNSIGNED NOT NULL,
  message VARCHAR(500) NOT NULL,
  status ENUM('pending', 'accepted', 'declined', 'completed') NOT NULL,
  created_at VARCHAR(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  UNIQUE KEY applications_job_employee (job_id, employee_id),
  INDEX applications_employee (employee_id),
  FOREIGN KEY (job_id) REFERENCES jobs (id),
  FOREIGN KEY (employee_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS reviews (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  application_id BIGINT UNSIGNED NOT NULL,
  author_id BIGINT UNSIGNED NOT NULL,
  recipient_id BIGINT UNSIGNED NOT NULL,
  rating TINYINT UNSIGNED NOT NULL,
  comment VARCHAR(500) NOT NULL,
  job_rating TINYINT UNSIGNED,
  job_comment VARCHAR(500) NOT NULL,
  created_at VARCHAR(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  UNIQUE KEY reviews_application_author (application_id, author_id),
  INDEX reviews_recipient (recipient_id),
  INDEX reviews_author (author_id),
  CONSTRAINT reviews_rating_range CHECK (rating BETWEEN 1 AND 5),
  CONSTRAINT reviews_job_rating_range CHECK (job_rating BETWEEN 1 AND 5),
  FOREIGN KEY (application_id) REFERENCES applications (id),
  FOREIGN KEY (author_id) REFERENCES users (id),
  FOREIGN KEY (recipient_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS admin_logins (
  user_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  username VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
  FOREIGN KEY (user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS job_places (
  job_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  place_name VARCHAR(120) NOT NULL,
  barangay VARCHAR(80) NOT NULL,
  purok VARCHAR(80) NOT NULL,
  latitude DECIMAL(9, 6) NOT NULL,
  longitude DECIMAL(9, 6) NOT NULL,
  pin_type ENUM('landmark', 'barangay', 'pin') NOT NULL,
  CONSTRAINT job_places_latitude CHECK (latitude BETWEEN -90 AND 90),
  CONSTRAINT job_places_longitude CHECK (longitude BETWEEN -180 AND 180),
  FOREIGN KEY (job_id) REFERENCES jobs (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS application_messages (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  application_id BIGINT UNSIGNED NOT NULL,
  sender_id BIGINT UNSIGNED NOT NULL,
  body VARCHAR(1000) NOT NULL,
  message_key VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  created_at VARCHAR(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  UNIQUE KEY application_messages_sender_key (application_id, sender_id, message_key),
  INDEX application_messages_history (application_id, id),
  FOREIGN KEY (application_id) REFERENCES applications (id),
  FOREIGN KEY (sender_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Add only the missing columns so this works on both MySQL and MariaDB.
SELECT GROUP_CONCAT(CONCAT('ADD COLUMN ', changes.column_name, ' ', changes.definition) SEPARATOR ', ')
INTO @job_columns
FROM (
  SELECT 'status' AS column_name, 'ENUM(''open'', ''closed'') NOT NULL DEFAULT ''open''' AS definition
  UNION ALL SELECT 'workers_needed', 'TINYINT UNSIGNED NOT NULL DEFAULT 50 CHECK (workers_needed BETWEEN 1 AND 50)'
  UNION ALL SELECT 'start_date', 'VARCHAR(10) CHARACTER SET ascii COLLATE ascii_bin'
  UNION ALL SELECT 'deadline', 'VARCHAR(10) CHARACTER SET ascii COLLATE ascii_bin'
  UNION ALL SELECT 'removed', 'TINYINT UNSIGNED NOT NULL DEFAULT 0'
) AS changes
LEFT JOIN information_schema.COLUMNS AS existing
  ON existing.TABLE_SCHEMA = DATABASE() AND existing.TABLE_NAME = 'jobs' AND existing.COLUMN_NAME = changes.column_name
WHERE existing.COLUMN_NAME IS NULL;
SET @migration = IFNULL(CONCAT('ALTER TABLE jobs ', @job_columns), 'DO 0');
PREPARE migrate_bountybai FROM @migration;
EXECUTE migrate_bountybai;
DEALLOCATE PREPARE migrate_bountybai;

SELECT GROUP_CONCAT(CONCAT('ADD COLUMN ', changes.column_name, ' ', changes.definition) SEPARATOR ', ')
INTO @user_columns
FROM (
  SELECT 'bio' AS column_name, 'VARCHAR(500) NOT NULL DEFAULT ''''' AS definition
  UNION ALL SELECT 'skills', 'VARCHAR(300) NOT NULL DEFAULT '''''
  UNION ALL SELECT 'phone', 'VARCHAR(32) NOT NULL DEFAULT '''''
  UNION ALL SELECT 'suspended', 'TINYINT UNSIGNED NOT NULL DEFAULT 0'
) AS changes
LEFT JOIN information_schema.COLUMNS AS existing
  ON existing.TABLE_SCHEMA = DATABASE() AND existing.TABLE_NAME = 'users' AND existing.COLUMN_NAME = changes.column_name
WHERE existing.COLUMN_NAME IS NULL;
SET @migration = IFNULL(CONCAT('ALTER TABLE users ', @user_columns), 'DO 0');
PREPARE migrate_bountybai FROM @migration;
EXECUTE migrate_bountybai;
DEALLOCATE PREPARE migrate_bountybai;

SET @migration = IF(EXISTS (
  SELECT 1 FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'applications' AND COLUMN_NAME = 'status'
    AND COLUMN_TYPE NOT LIKE '%fired%'
), 'ALTER TABLE applications MODIFY status ENUM(''pending'', ''accepted'', ''declined'', ''completed'', ''withdrawn'', ''fired'') NOT NULL', 'DO 0');
PREPARE migrate_bountybai FROM @migration;
EXECUTE migrate_bountybai;
DEALLOCATE PREPARE migrate_bountybai;

CREATE TABLE IF NOT EXISTS password_resets (
  user_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  code_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  expires_at BIGINT UNSIGNED NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS reports (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  reporter_id BIGINT UNSIGNED NOT NULL,
  target_type ENUM('job', 'user', 'message') NOT NULL,
  target_id BIGINT UNSIGNED NOT NULL,
  reason VARCHAR(500) NOT NULL,
  status ENUM('pending', 'resolved') NOT NULL DEFAULT 'pending',
  created_at VARCHAR(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  UNIQUE KEY reports_once (reporter_id, target_type, target_id),
  FOREIGN KEY (reporter_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS blocks (
  blocker_id BIGINT UNSIGNED NOT NULL,
  blocked_id BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (blocker_id, blocked_id),
  INDEX blocks_blocked (blocked_id),
  FOREIGN KEY (blocker_id) REFERENCES users (id),
  FOREIGN KEY (blocked_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS schema_version (version INT NOT NULL PRIMARY KEY)
  ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO schema_version (version) VALUES (6) ON DUPLICATE KEY UPDATE version = 6;

SELECT DATABASE() AS database_name, version AS schema_version
FROM schema_version
WHERE version = 6;
