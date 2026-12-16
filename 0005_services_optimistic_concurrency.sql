-- MELOVA V31 : contrôle de concurrence optimiste pour les dossiers SERVICES.
-- À exécuter une seule fois après les migrations 0001 à 0004.
ALTER TABLE services_requests ADD COLUMN updated_at TEXT;
UPDATE services_requests SET updated_at = created_at WHERE updated_at IS NULL OR updated_at = '';
CREATE INDEX IF NOT EXISTS idx_services_requests_updated ON services_requests(updated_at);
