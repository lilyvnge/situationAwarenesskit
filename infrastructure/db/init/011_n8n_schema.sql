-- The free Render tier permits one active PostgreSQL instance. Keep n8n's
-- internal tables isolated from application tables in a dedicated schema.
CREATE SCHEMA IF NOT EXISTS n8n AUTHORIZATION CURRENT_USER;
