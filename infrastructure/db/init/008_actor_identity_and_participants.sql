CREATE OR REPLACE FUNCTION normalize_actor_alias(value TEXT)
RETURNS TEXT
LANGUAGE SQL
IMMUTABLE
PARALLEL SAFE
AS $$
    SELECT NULLIF(
        TRIM(REGEXP_REPLACE(LOWER(COALESCE(value, '')), '[^[:alnum:]]+', ' ', 'g')),
        ''
    );
$$;

CREATE TABLE IF NOT EXISTS actor_aliases (
    id BIGSERIAL PRIMARY KEY,
    actor_id INT NOT NULL REFERENCES actors(id) ON DELETE CASCADE,
    alias TEXT NOT NULL,
    normalized_alias TEXT NOT NULL,
    source TEXT DEFAULT 'classifier',
    created_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE (normalized_alias)
);

CREATE INDEX IF NOT EXISTS idx_actor_aliases_actor_id
ON actor_aliases (actor_id);

INSERT INTO actor_aliases (actor_id, alias, normalized_alias, source)
SELECT id, name, normalize_actor_alias(name), 'canonical_name'
FROM actors
WHERE normalize_actor_alias(name) IS NOT NULL
ON CONFLICT (normalized_alias) DO NOTHING;

CREATE OR REPLACE FUNCTION resolve_actor_identity(
    canonical_name TEXT,
    actor_aliases_input TEXT[] DEFAULT ARRAY[]::TEXT[],
    actor_type_input TEXT DEFAULT 'unknown',
    actor_country_input TEXT DEFAULT NULL
)
RETURNS INT
LANGUAGE plpgsql
AS $$
DECLARE
    resolved_actor_id INT;
    identity_name TEXT := NULLIF(TRIM(canonical_name), '');
    candidate_alias TEXT;
    candidate_keys TEXT[];
BEGIN
    IF identity_name IS NULL THEN
        RETURN NULL;
    END IF;

    SELECT ARRAY_REMOVE(ARRAY_AGG(DISTINCT normalize_actor_alias(value)), NULL)
    INTO candidate_keys
    FROM UNNEST(ARRAY_PREPEND(identity_name, COALESCE(actor_aliases_input, ARRAY[]::TEXT[]))) AS value;

    SELECT aa.actor_id
    INTO resolved_actor_id
    FROM actor_aliases aa
    WHERE aa.normalized_alias = ANY(candidate_keys)
    ORDER BY
        CASE WHEN aa.normalized_alias = normalize_actor_alias(identity_name) THEN 0 ELSE 1 END,
        aa.id
    LIMIT 1;

    IF resolved_actor_id IS NULL THEN
        INSERT INTO actors (name, aliases, type, country)
        VALUES (
            identity_name,
            ARRAY_REMOVE(COALESCE(actor_aliases_input, ARRAY[]::TEXT[]), NULL),
            COALESCE(NULLIF(TRIM(actor_type_input), ''), 'unknown'),
            NULLIF(TRIM(actor_country_input), '')
        )
        ON CONFLICT (name) DO UPDATE SET
            aliases = ARRAY(
                SELECT DISTINCT alias_value
                FROM UNNEST(
                    COALESCE(actors.aliases, ARRAY[]::TEXT[])
                    || COALESCE(EXCLUDED.aliases, ARRAY[]::TEXT[])
                ) AS alias_value
                WHERE NULLIF(TRIM(alias_value), '') IS NOT NULL
            ),
            type = CASE
                WHEN actors.type IS NULL OR actors.type = 'unknown' THEN EXCLUDED.type
                ELSE actors.type
            END,
            country = COALESCE(actors.country, EXCLUDED.country)
        RETURNING id INTO resolved_actor_id;
    ELSE
        UPDATE actors
        SET
            aliases = ARRAY(
                SELECT DISTINCT alias_value
                FROM UNNEST(
                    COALESCE(actors.aliases, ARRAY[]::TEXT[])
                    || COALESCE(actor_aliases_input, ARRAY[]::TEXT[])
                    || ARRAY[identity_name]
                ) AS alias_value
                WHERE NULLIF(TRIM(alias_value), '') IS NOT NULL
            ),
            type = CASE
                WHEN actors.type IS NULL OR actors.type = 'unknown'
                    THEN COALESCE(NULLIF(TRIM(actor_type_input), ''), actors.type)
                ELSE actors.type
            END,
            country = COALESCE(actors.country, NULLIF(TRIM(actor_country_input), ''))
        WHERE id = resolved_actor_id;
    END IF;

    FOREACH candidate_alias IN ARRAY ARRAY_PREPEND(identity_name, COALESCE(actor_aliases_input, ARRAY[]::TEXT[]))
    LOOP
        IF normalize_actor_alias(candidate_alias) IS NOT NULL THEN
            INSERT INTO actor_aliases (actor_id, alias, normalized_alias, source)
            VALUES (
                resolved_actor_id,
                TRIM(candidate_alias),
                normalize_actor_alias(candidate_alias),
                CASE WHEN candidate_alias = identity_name THEN 'canonical_name' ELSE 'classifier' END
            )
            ON CONFLICT (normalized_alias) DO NOTHING;
        END IF;
    END LOOP;

    RETURN resolved_actor_id;
END;
$$;

CREATE TABLE IF NOT EXISTS event_actor_participants (
    id BIGSERIAL PRIMARY KEY,
    event_id BIGINT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    actor_id INT NOT NULL REFERENCES actors(id) ON DELETE RESTRICT,
    role TEXT NOT NULL DEFAULT 'participant',
    side TEXT NOT NULL DEFAULT 'unknown',
    raw_name TEXT,
    confidence TEXT,
    is_primary BOOLEAN DEFAULT FALSE,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    CHECK (role IN ('initiator', 'target', 'participant', 'supporter', 'commander', 'affected', 'mediator', 'unknown')),
    CHECK (side IN ('side_a', 'side_b', 'side_c', 'side_d', 'neutral', 'affected', 'unknown')),
    CHECK (confidence IS NULL OR confidence IN ('high', 'medium', 'low')),
    UNIQUE (event_id, actor_id, role, side)
);

ALTER TABLE event_actor_participants
DROP CONSTRAINT IF EXISTS event_actor_participants_side_check;

ALTER TABLE event_actor_participants
ADD CONSTRAINT event_actor_participants_side_check
CHECK (side IN ('side_a', 'side_b', 'side_c', 'side_d', 'neutral', 'affected', 'unknown'));

CREATE INDEX IF NOT EXISTS idx_event_actor_participants_event
ON event_actor_participants (event_id);

CREATE INDEX IF NOT EXISTS idx_event_actor_participants_actor
ON event_actor_participants (actor_id, event_id);

INSERT INTO event_actor_participants (
    event_id,
    actor_id,
    role,
    side,
    raw_name,
    confidence,
    is_primary
)
SELECT e.id, actor_initiator_id, 'initiator', 'side_a', a.name, ai_confidence, TRUE
FROM events e
JOIN actors a ON a.id = e.actor_initiator_id
WHERE actor_initiator_id IS NOT NULL
ON CONFLICT (event_id, actor_id, role, side) DO NOTHING;

INSERT INTO event_actor_participants (
    event_id,
    actor_id,
    role,
    side,
    raw_name,
    confidence,
    is_primary
)
SELECT e.id, actor_target_id, 'target', 'side_b', a.name, ai_confidence, TRUE
FROM events e
JOIN actors a ON a.id = e.actor_target_id
WHERE actor_target_id IS NOT NULL
ON CONFLICT (event_id, actor_id, role, side) DO NOTHING;

CREATE OR REPLACE FUNCTION merge_actor_identities(
    target_actor_id_input INT,
    source_actor_ids_input INT[],
    additional_aliases_input TEXT[] DEFAULT ARRAY[]::TEXT[]
)
RETURNS INT
LANGUAGE plpgsql
AS $$
DECLARE
    source_actor_ids INT[];
    merged_aliases TEXT[];
    alias_value TEXT;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM actors WHERE id = target_actor_id_input) THEN
        RAISE EXCEPTION 'Target actor % does not exist', target_actor_id_input;
    END IF;

    SELECT COALESCE(ARRAY_AGG(DISTINCT actor_id), ARRAY[]::INT[])
    INTO source_actor_ids
    FROM UNNEST(COALESCE(source_actor_ids_input, ARRAY[]::INT[])) AS actor_id
    WHERE actor_id <> target_actor_id_input
      AND EXISTS (SELECT 1 FROM actors WHERE id = actor_id);

    SELECT COALESCE(ARRAY_AGG(DISTINCT candidate), ARRAY[]::TEXT[])
    INTO merged_aliases
    FROM (
        SELECT NULLIF(TRIM(actor.name), '') AS candidate
        FROM actors actor
        WHERE actor.id = target_actor_id_input OR actor.id = ANY(source_actor_ids)
        UNION ALL
        SELECT NULLIF(TRIM(existing_alias), '')
        FROM actors actor
        CROSS JOIN LATERAL UNNEST(COALESCE(actor.aliases, ARRAY[]::TEXT[])) AS existing_alias
        WHERE actor.id = target_actor_id_input OR actor.id = ANY(source_actor_ids)
        UNION ALL
        SELECT NULLIF(TRIM(actor_alias.alias), '')
        FROM actor_aliases actor_alias
        WHERE actor_alias.actor_id = target_actor_id_input OR actor_alias.actor_id = ANY(source_actor_ids)
        UNION ALL
        SELECT NULLIF(TRIM(extra_alias), '')
        FROM UNNEST(COALESCE(additional_aliases_input, ARRAY[]::TEXT[])) AS extra_alias
    ) aliases
    WHERE candidate IS NOT NULL;

    INSERT INTO event_actor_participants (
        event_id,
        actor_id,
        role,
        side,
        raw_name,
        confidence,
        is_primary
    )
    SELECT
        participant.event_id,
        target_actor_id_input,
        participant.role,
        participant.side,
        participant.raw_name,
        participant.confidence,
        participant.is_primary
    FROM event_actor_participants participant
    WHERE participant.actor_id = ANY(source_actor_ids)
    ON CONFLICT (event_id, actor_id, role, side) DO UPDATE SET
        raw_name = COALESCE(event_actor_participants.raw_name, EXCLUDED.raw_name),
        confidence = COALESCE(event_actor_participants.confidence, EXCLUDED.confidence),
        is_primary = event_actor_participants.is_primary OR EXCLUDED.is_primary;

    DELETE FROM event_actor_participants
    WHERE actor_id = ANY(source_actor_ids);

    UPDATE events
    SET actor_initiator_id = target_actor_id_input
    WHERE actor_initiator_id = ANY(source_actor_ids);

    UPDATE events
    SET actor_target_id = target_actor_id_input
    WHERE actor_target_id = ANY(source_actor_ids);

    DELETE FROM actor_aliases
    WHERE actor_id = target_actor_id_input OR actor_id = ANY(source_actor_ids);

    UPDATE actors
    SET aliases = ARRAY(
        SELECT DISTINCT candidate
        FROM UNNEST(merged_aliases) AS candidate
        WHERE normalize_actor_alias(candidate) <> normalize_actor_alias(actors.name)
        ORDER BY candidate
    )
    WHERE id = target_actor_id_input;

    FOREACH alias_value IN ARRAY merged_aliases
    LOOP
        INSERT INTO actor_aliases (actor_id, alias, normalized_alias, source)
        VALUES (
            target_actor_id_input,
            alias_value,
            normalize_actor_alias(alias_value),
            CASE
                WHEN normalize_actor_alias(alias_value) = (
                    SELECT normalize_actor_alias(name) FROM actors WHERE id = target_actor_id_input
                ) THEN 'canonical_name'
                ELSE 'analyst_merge'
            END
        )
        ON CONFLICT (normalized_alias) DO UPDATE SET
            actor_id = EXCLUDED.actor_id,
            alias = EXCLUDED.alias,
            source = EXCLUDED.source;
    END LOOP;

    DELETE FROM actors
    WHERE id = ANY(source_actor_ids);

    RETURN target_actor_id_input;
END;
$$;
