-- MELOVA V22 : index de maintenance des compteurs anti-abus.
-- Migration idempotente. Les lignes de plus de 48 h sont purgées opportunistement
-- par le Worker ; aucune donnée de demande client n'est concernée.
CREATE INDEX IF NOT EXISTS idx_public_rate_limits_updated
ON public_rate_limits(updated_at);
