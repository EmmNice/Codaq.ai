-- School portal. Amounts in minor units. Results are visible to parents only after publication.
CREATE TABLE IF NOT EXISTS classes (id text PRIMARY KEY, name text NOT NULL);
CREATE TABLE IF NOT EXISTS subjects (id text PRIMARY KEY, name text NOT NULL);
CREATE TABLE IF NOT EXISTS students (
  id text PRIMARY KEY,
  admission_no text NOT NULL UNIQUE,
  first_name text NOT NULL,
  last_name text NOT NULL,
  class_id text NOT NULL,
  created_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS students_class ON students (class_id);
CREATE TABLE IF NOT EXISTS student_guardians (student_id text NOT NULL, phone text NOT NULL, PRIMARY KEY (student_id, phone));
CREATE INDEX IF NOT EXISTS student_guardians_phone ON student_guardians (phone);
CREATE TABLE IF NOT EXISTS teacher_classes (phone text NOT NULL, class_id text NOT NULL, PRIMARY KEY (phone, class_id));
CREATE TABLE IF NOT EXISTS results (
  student_id text NOT NULL,
  term text NOT NULL,
  subject_id text NOT NULL,
  ca integer,
  exam integer,
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (student_id, term, subject_id)
);
CREATE TABLE IF NOT EXISTS result_publications (class_id text NOT NULL, term text NOT NULL, published_at timestamptz NOT NULL, PRIMARY KEY (class_id, term));
CREATE TABLE IF NOT EXISTS invoices (
  id text PRIMARY KEY,
  student_id text NOT NULL,
  term text NOT NULL,
  description text NOT NULL,
  amount_minor bigint NOT NULL,
  paid_minor bigint NOT NULL DEFAULT 0,
  status text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (student_id, term, description)
);
CREATE TABLE IF NOT EXISTS invoice_payments (
  id text PRIMARY KEY,
  invoice_id text NOT NULL,
  amount_minor bigint NOT NULL,
  method text NOT NULL,
  reference text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS announcements (
  id text PRIMARY KEY,
  title text NOT NULL,
  body text NOT NULL,
  class_id text,
  created_at timestamptz NOT NULL
);
