-- Law Market — Neon Postgres schema
-- Run once in Neon SQL editor (or psql "$DATABASE_URL" -f schema.sql)

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS lawyers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  phone TEXT,
  whatsapp TEXT,
  country TEXT NOT NULL,
  city TEXT NOT NULL,
  area TEXT,
  courts TEXT,
  specializations TEXT[] NOT NULL DEFAULT '{}',
  experience_years INT NOT NULL DEFAULT 0 CHECK (experience_years >= 0),
  cases_solved INT NOT NULL DEFAULT 0 CHECK (cases_solved >= 0),
  languages TEXT[] NOT NULL DEFAULT '{}',
  consult_fee NUMERIC(12,2),
  case_fee NUMERIC(12,2),
  currency TEXT NOT NULL DEFAULT 'PKR',
  bar_council TEXT,
  licence_no TEXT,
  verification_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (verification_status IN ('pending','under_review','verified','rejected')),
  is_featured BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_lawyers_country_city ON lawyers(country, city);
CREATE INDEX IF NOT EXISTS idx_lawyers_status ON lawyers(verification_status);

CREATE TABLE IF NOT EXISTS cases (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_name TEXT NOT NULL,
  client_email TEXT,
  client_phone TEXT,
  country TEXT NOT NULL,
  city TEXT NOT NULL,
  case_type TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  urgency TEXT NOT NULL DEFAULT 'normal' CHECK (urgency IN ('low','normal','high','urgent')),
  status TEXT NOT NULL DEFAULT 'posted'
    CHECK (status IN ('posted','matched','hired','filing','hearings','closed','cancelled')),
  assigned_lawyer_id UUID REFERENCES lawyers(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_cases_status ON cases(status);
CREATE INDEX IF NOT EXISTS idx_cases_city_type ON cases(city, case_type);

CREATE TABLE IF NOT EXISTS reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  lawyer_id UUID NOT NULL REFERENCES lawyers(id) ON DELETE CASCADE,
  client_name TEXT NOT NULL,
  rating INT NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment TEXT,
  is_approved BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_reviews_lawyer ON reviews(lawyer_id);

CREATE TABLE IF NOT EXISTS appointments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  lawyer_id UUID REFERENCES lawyers(id) ON DELETE SET NULL,
  client_name TEXT NOT NULL,
  client_phone TEXT,
  client_email TEXT,
  mode TEXT NOT NULL DEFAULT 'in_person' CHECK (mode IN ('in_person','video','phone')),
  scheduled_at TIMESTAMPTZ NOT NULL,
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'requested'
    CHECK (status IN ('requested','confirmed','completed','cancelled','no_show')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_appointments_lawyer ON appointments(lawyer_id, scheduled_at);

-- Single-row platform settings. Payout fields are stored AES-256-GCM encrypted
-- (see src/crypto.js); never store raw IBAN/bank details in plaintext.
CREATE TABLE IF NOT EXISTS platform_settings (
  id INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  commission_pct NUMERIC(5,2) NOT NULL DEFAULT 12.50,
  adsense_publisher_id TEXT,
  payout_encrypted TEXT,          -- encrypted JSON: bank name/title/IBAN/Payoneer/Easypaisa/JazzCash
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO platform_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
