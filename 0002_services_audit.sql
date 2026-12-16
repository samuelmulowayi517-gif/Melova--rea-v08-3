-- MELOVA V18 : journal des changements de statut du registre commercial.
CREATE TABLE IF NOT EXISTS services_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reference TEXT NOT NULL,
  action TEXT NOT NULL,
  actor TEXT NOT NULL,
  details TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY(reference) REFERENCES services_requests(reference)
);
CREATE INDEX IF NOT EXISTS idx_services_audit_reference ON services_audit(reference, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_services_audit_created ON services_audit(created_at DESC);
