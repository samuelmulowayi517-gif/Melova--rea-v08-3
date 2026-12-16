-- MELOVA V21 : protection anti-abus D1 pour les soumissions publiques.
CREATE TABLE IF NOT EXISTS public_rate_limits (
  rate_key TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  hit_count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_public_rate_limits_updated ON public_rate_limits(updated_at);
