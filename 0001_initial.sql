CREATE TABLE IF NOT EXISTS ecoute_records (
  reference TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  department TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  record_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ecoute_records_created ON ecoute_records(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ecoute_records_status ON ecoute_records(status);
CREATE INDEX IF NOT EXISTS idx_ecoute_records_department ON ecoute_records(department);
CREATE TABLE IF NOT EXISTS ecoute_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reference TEXT NOT NULL,
  action TEXT NOT NULL,
  actor TEXT NOT NULL,
  details TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY(reference) REFERENCES ecoute_records(reference)
);
CREATE INDEX IF NOT EXISTS idx_ecoute_audit_reference ON ecoute_audit(reference, created_at DESC);

CREATE TABLE IF NOT EXISTS services_requests (
  reference TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  category TEXT NOT NULL,
  created_at TEXT NOT NULL,
  record_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_services_requests_created ON services_requests(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_services_requests_status ON services_requests(status);
