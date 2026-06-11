-- ============================================================
--  ClinicOS v1.0  —  PostgreSQL Database Schema
--  Database: PostgreSQL 15+
--  Run:  psql -U postgres -d clinicos -f schema.sql
-- ============================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";   -- for gen_random_uuid()

-- ─────────────────────────────────────────
-- 1. CLINIC BRANCHES
-- ─────────────────────────────────────────
CREATE TABLE clinic_branches (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name          VARCHAR(120) NOT NULL,
  address       TEXT NOT NULL,
  city          VARCHAR(80),
  state         VARCHAR(80),
  pincode       VARCHAR(10),
  phone         VARCHAR(15),
  email         VARCHAR(120),
  is_active     BOOLEAN DEFAULT TRUE,
  created_at    TIMESTAMPTZ DEFAULT NOW()
);

-- ─────────────────────────────────────────
-- 2. USERS  (all roles: patient, doctor, admin, receptionist)
-- ─────────────────────────────────────────
CREATE TABLE users (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  mobile        VARCHAR(15) UNIQUE NOT NULL,
  email         VARCHAR(120) UNIQUE,
  password_hash TEXT NOT NULL,
  role          VARCHAR(20) NOT NULL CHECK (role IN ('patient','doctor','admin','receptionist')),
  full_name     VARCHAR(120) NOT NULL,
  language_pref VARCHAR(10) DEFAULT 'en' CHECK (language_pref IN ('en','hi','mr')),
  is_active     BOOLEAN DEFAULT TRUE,
  created_at    TIMESTAMPTZ DEFAULT NOW(),
  updated_at    TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_users_mobile ON users(mobile);
CREATE INDEX idx_users_role   ON users(role);

-- ─────────────────────────────────────────
-- 3. PATIENTS
-- ─────────────────────────────────────────
CREATE TABLE patients (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  branch_id       UUID REFERENCES clinic_branches(id),
  date_of_birth   DATE,
  gender          VARCHAR(10) CHECK (gender IN ('male','female','other')),
  blood_group     VARCHAR(5),
  allergies       TEXT[],
  emergency_name  VARCHAR(120),
  emergency_phone VARCHAR(15),
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  updated_at      TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX idx_patients_user ON patients(user_id);

-- ─────────────────────────────────────────
-- 4. DOCTORS
-- ─────────────────────────────────────────
CREATE TABLE doctors (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  branch_id        UUID REFERENCES clinic_branches(id),
  specialisation   VARCHAR(100),
  qualification    VARCHAR(200),
  registration_no  VARCHAR(50) UNIQUE NOT NULL,
  consultation_fee NUMERIC(10,2) NOT NULL DEFAULT 0,
  available_days   TEXT[],          -- e.g. ['Mon','Tue','Wed']
  slot_duration    INT DEFAULT 15,  -- minutes per slot
  bio              TEXT,
  created_at       TIMESTAMPTZ DEFAULT NOW(),
  updated_at       TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX idx_doctors_user ON doctors(user_id);

-- ─────────────────────────────────────────
-- 5. APPOINTMENTS
-- ─────────────────────────────────────────
CREATE TABLE appointments (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id      UUID NOT NULL REFERENCES patients(id),
  doctor_id       UUID NOT NULL REFERENCES doctors(id),
  branch_id       UUID REFERENCES clinic_branches(id),
  scheduled_at    TIMESTAMPTZ NOT NULL,
  duration_min    INT DEFAULT 15,
  reason          TEXT,
  token_number    INT,
  status          VARCHAR(20) DEFAULT 'pending'
                  CHECK (status IN ('pending','confirmed','in_progress','completed','cancelled','no_show')),
  notes           TEXT,
  cancelled_by    UUID REFERENCES users(id),
  cancel_reason   TEXT,
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  updated_at      TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_appt_patient   ON appointments(patient_id);
CREATE INDEX idx_appt_doctor    ON appointments(doctor_id);
CREATE INDEX idx_appt_scheduled ON appointments(scheduled_at);
CREATE INDEX idx_appt_status    ON appointments(status);

-- Prevent double-booking the same doctor slot
CREATE UNIQUE INDEX idx_appt_no_overlap
  ON appointments(doctor_id, scheduled_at)
  WHERE status NOT IN ('cancelled','no_show');

-- ─────────────────────────────────────────
-- 6. PRESCRIPTIONS
-- ─────────────────────────────────────────
CREATE TABLE prescriptions (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  appointment_id  UUID REFERENCES appointments(id),
  patient_id      UUID NOT NULL REFERENCES patients(id),
  doctor_id       UUID NOT NULL REFERENCES doctors(id),
  issued_at       TIMESTAMPTZ DEFAULT NOW(),
  valid_until     DATE,
  diagnosis       TEXT,
  medicines       JSONB NOT NULL DEFAULT '[]',
  -- medicines JSON shape:
  -- [{ "name":"Paracetamol 500mg","dose":"1 tab","freq":"TDS","duration":"5 days","instructions":"After food" }]
  advice          TEXT,
  pdf_url         TEXT,
  created_at      TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_rx_patient ON prescriptions(patient_id);
CREATE INDEX idx_rx_doctor  ON prescriptions(doctor_id);

-- ─────────────────────────────────────────
-- 7. LAB REPORTS
-- ─────────────────────────────────────────
CREATE TABLE lab_reports (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id     UUID NOT NULL REFERENCES patients(id),
  ordered_by     UUID REFERENCES doctors(id),
  appointment_id UUID REFERENCES appointments(id),
  test_name      VARCHAR(200) NOT NULL,
  lab_name       VARCHAR(120),
  collected_at   TIMESTAMPTZ,
  reported_at    TIMESTAMPTZ,
  result_summary VARCHAR(20) DEFAULT 'pending'
                 CHECK (result_summary IN ('pending','normal','review','critical')),
  result_data    JSONB,            -- structured numeric values
  file_url       TEXT,             -- uploaded PDF path
  created_at     TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_lab_patient ON lab_reports(patient_id);

-- ─────────────────────────────────────────
-- 8. INVOICES
-- ─────────────────────────────────────────
CREATE TABLE invoices (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_number  VARCHAR(30) UNIQUE NOT NULL,  -- INV-2024-031
  patient_id      UUID NOT NULL REFERENCES patients(id),
  appointment_id  UUID REFERENCES appointments(id),
  branch_id       UUID REFERENCES clinic_branches(id),
  line_items      JSONB NOT NULL DEFAULT '[]',
  -- [{ "description":"Consultation","qty":1,"unit_price":500,"total":500 }]
  subtotal        NUMERIC(12,2) NOT NULL DEFAULT 0,
  discount        NUMERIC(12,2) DEFAULT 0,
  tax             NUMERIC(12,2) DEFAULT 0,
  total           NUMERIC(12,2) NOT NULL DEFAULT 0,
  status          VARCHAR(20) DEFAULT 'unpaid'
                  CHECK (status IN ('draft','unpaid','partially_paid','paid','cancelled')),
  due_date        DATE,
  pdf_url         TEXT,
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  updated_at      TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_invoice_patient ON invoices(patient_id);
CREATE INDEX idx_invoice_status  ON invoices(status);

-- Auto-generate invoice number
CREATE SEQUENCE invoice_seq START 1;
CREATE OR REPLACE FUNCTION set_invoice_number()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.invoice_number IS NULL OR NEW.invoice_number = '' THEN
    NEW.invoice_number := 'INV-' || TO_CHAR(NOW(), 'YYYY') || '-' ||
                          LPAD(NEXTVAL('invoice_seq')::TEXT, 3, '0');
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_invoice_number
  BEFORE INSERT ON invoices
  FOR EACH ROW EXECUTE FUNCTION set_invoice_number();

-- ─────────────────────────────────────────
-- 9. PAYMENTS
-- ─────────────────────────────────────────
CREATE TABLE payments (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id       UUID NOT NULL REFERENCES invoices(id),
  patient_id       UUID NOT NULL REFERENCES patients(id),
  gateway          VARCHAR(30) DEFAULT 'razorpay',
  gateway_order_id VARCHAR(100),
  gateway_pay_id   VARCHAR(100),
  amount           NUMERIC(12,2) NOT NULL,
  currency         VARCHAR(5) DEFAULT 'INR',
  status           VARCHAR(20) DEFAULT 'created'
                   CHECK (status IN ('created','authorized','captured','failed','refunded')),
  method           VARCHAR(30),    -- upi / card / netbanking / wallet
  webhook_payload  JSONB,
  paid_at          TIMESTAMPTZ,
  created_at       TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_pay_invoice ON payments(invoice_id);
CREATE INDEX idx_pay_gateway ON payments(gateway_order_id);

-- ─────────────────────────────────────────
-- 10. INSURANCE CLAIMS
-- ─────────────────────────────────────────
CREATE TABLE insurance_claims (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id       UUID NOT NULL REFERENCES patients(id),
  invoice_id       UUID REFERENCES invoices(id),
  insurer_name     VARCHAR(120),
  policy_number    VARCHAR(80),
  claim_amount     NUMERIC(12,2),
  approved_amount  NUMERIC(12,2),
  status           VARCHAR(20) DEFAULT 'submitted'
                   CHECK (status IN ('submitted','under_review','approved','rejected','settled')),
  submitted_at     TIMESTAMPTZ DEFAULT NOW(),
  settled_at       TIMESTAMPTZ,
  remarks          TEXT
);

-- ─────────────────────────────────────────
-- 11. NOTIFICATIONS
-- ─────────────────────────────────────────
CREATE TABLE notifications (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES users(id),
  type        VARCHAR(40) NOT NULL,   -- appointment_reminder / invoice_due / report_ready
  title       VARCHAR(200),
  body        TEXT,
  channel     VARCHAR(20) DEFAULT 'push'
              CHECK (channel IN ('push','sms','email','whatsapp')),
  is_read     BOOLEAN DEFAULT FALSE,
  sent_at     TIMESTAMPTZ,
  created_at  TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_notif_user   ON notifications(user_id);
CREATE INDEX idx_notif_unread ON notifications(user_id, is_read) WHERE is_read = FALSE;

-- ─────────────────────────────────────────
-- 12. CHAT SESSIONS
-- ─────────────────────────────────────────
CREATE TABLE chat_sessions (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      UUID NOT NULL REFERENCES users(id),
  language     VARCHAR(5) DEFAULT 'en',
  status       VARCHAR(20) DEFAULT 'active'
               CHECK (status IN ('active','resolved','escalated')),
  escalated_to VARCHAR(30),   -- human_operator / admin / accounts_team
  context      JSONB,          -- current workflow state
  started_at   TIMESTAMPTZ DEFAULT NOW(),
  ended_at     TIMESTAMPTZ
);

CREATE INDEX idx_chat_user ON chat_sessions(user_id);

-- ─────────────────────────────────────────
-- 13. CHAT MESSAGES
-- ─────────────────────────────────────────
CREATE TABLE chat_messages (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id UUID NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
  role       VARCHAR(10) NOT NULL CHECK (role IN ('user','assistant','system')),
  content    TEXT NOT NULL,
  intent     VARCHAR(50),        -- detected intent
  metadata   JSONB,              -- attachments, voice, quick-action
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_msg_session ON chat_messages(session_id);

-- ─────────────────────────────────────────
-- 14. AUDIT LOGS
-- ─────────────────────────────────────────
CREATE TABLE audit_logs (
  id          BIGSERIAL PRIMARY KEY,
  actor_id    UUID REFERENCES users(id),
  action      VARCHAR(80) NOT NULL,  -- patient.view / invoice.pay / prescription.download
  resource    VARCHAR(40),
  resource_id UUID,
  ip_address  INET,
  user_agent  TEXT,
  old_data    JSONB,
  new_data    JSONB,
  created_at  TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_audit_actor    ON audit_logs(actor_id);
CREATE INDEX idx_audit_resource ON audit_logs(resource, resource_id);
CREATE INDEX idx_audit_created  ON audit_logs(created_at DESC);

-- ─────────────────────────────────────────
-- UTILITY: updated_at auto-trigger
-- ─────────────────────────────────────────
CREATE OR REPLACE FUNCTION touch_updated_at()
RETURNS TRIGGER AS $$
BEGIN NEW.updated_at = NOW(); RETURN NEW; END;
$$ LANGUAGE plpgsql;

DO $$
DECLARE tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['users','patients','doctors','appointments','invoices'] LOOP
    EXECUTE FORMAT('
      CREATE TRIGGER trg_updated_%1$s
      BEFORE UPDATE ON %1$s
      FOR EACH ROW EXECUTE FUNCTION touch_updated_at()', tbl);
  END LOOP;
END $$;

-- ─────────────────────────────────────────
-- SEED: Demo clinic branch
-- ─────────────────────────────────────────
INSERT INTO clinic_branches (name, address, city, state, pincode, phone, email)
VALUES ('ClinicOS Main Branch', '123 Health Street', 'Thane', 'Maharashtra', '400601',
        '+91-22-12345678', 'info@clinicos.in');
