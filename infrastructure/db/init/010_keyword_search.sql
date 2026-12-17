-- Searchable report text and a small analyst-controlled vocabulary.
ALTER TABLE osint_sources
ADD COLUMN IF NOT EXISTS search_document TSVECTOR
GENERATED ALWAYS AS (
    TO_TSVECTOR(
        'english'::regconfig,
        COALESCE(NULLIF(translated_text, ''), NULLIF(clean_text, ''), raw_text, '')
    )
) STORED;

CREATE INDEX IF NOT EXISTS idx_osint_sources_search_document
ON osint_sources USING GIN (search_document);

CREATE TABLE IF NOT EXISTS search_terms (
    id BIGSERIAL PRIMARY KEY,
    canonical_term TEXT NOT NULL,
    description TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_search_terms_canonical_lower
ON search_terms (LOWER(canonical_term));

CREATE TABLE IF NOT EXISTS search_term_aliases (
    id BIGSERIAL PRIMARY KEY,
    term_id BIGINT NOT NULL REFERENCES search_terms(id) ON DELETE CASCADE,
    alias TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (term_id, alias)
);

CREATE INDEX IF NOT EXISTS idx_search_term_aliases_lower
ON search_term_aliases (LOWER(alias));

WITH inserted_term AS (
    INSERT INTO search_terms (canonical_term, description)
    SELECT 'IED', 'Improvised explosive devices and common operational variants.'
    WHERE NOT EXISTS (
        SELECT 1 FROM search_terms WHERE LOWER(canonical_term) = 'ied'
    )
    RETURNING id
),
resolved_term AS (
    SELECT id FROM inserted_term
    UNION ALL
    SELECT id FROM search_terms WHERE LOWER(canonical_term) = 'ied'
    LIMIT 1
)
INSERT INTO search_term_aliases (term_id, alias)
SELECT resolved_term.id, alias
FROM resolved_term
CROSS JOIN (
    VALUES
        ('IED'),
        ('IEDs'),
        ('improvised explosive device'),
        ('improvised explosive devices'),
        ('roadside bomb'),
        ('roadside bombs'),
        ('VBIED'),
        ('VBIEDs'),
        ('vehicle-borne improvised explosive device'),
        ('vehicle-borne improvised explosive devices'),
        ('PBIED'),
        ('PBIEDs'),
        ('person-borne improvised explosive device'),
        ('person-borne improvised explosive devices')
) AS aliases(alias)
ON CONFLICT (term_id, alias) DO NOTHING;
