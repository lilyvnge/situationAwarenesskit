WITH location_matches AS (
    SELECT
        target.id,
        matched.geom,
        matched.match_scope
    FROM events target
    CROSS JOIN LATERAL (
        SELECT
            source.geom,
            CASE
                WHEN normalize_actor_alias(source.city) = normalize_actor_alias(target.city)
                    THEN 'city_match'
                ELSE 'admin1_match'
            END AS match_scope
        FROM events source
        WHERE source.id <> target.id
          AND source.geom IS NOT NULL
          AND LOWER(TRIM(source.country)) = LOWER(TRIM(target.country))
          AND (
                (
                    normalize_actor_alias(target.city) IS NOT NULL
                    AND normalize_actor_alias(source.city) = normalize_actor_alias(target.city)
                )
                OR
                (
                    normalize_actor_alias(COALESCE(target.state, target.admin1)) IS NOT NULL
                    AND normalize_actor_alias(COALESCE(source.state, source.admin1))
                        = normalize_actor_alias(COALESCE(target.state, target.admin1))
                )
          )
        ORDER BY
            CASE
                WHEN normalize_actor_alias(source.city) = normalize_actor_alias(target.city) THEN 0
                ELSE 1
            END,
            source.created_at DESC
        LIMIT 1
    ) matched
    WHERE target.geom IS NULL
)
UPDATE events target
SET
    geom = location_matches.geom,
    classification_metadata = COALESCE(target.classification_metadata, '{}'::JSONB)
        || JSONB_BUILD_OBJECT('geolocation_precision', location_matches.match_scope)
FROM location_matches
WHERE target.id = location_matches.id;

WITH country_centroids(country, longitude, latitude) AS (
    VALUES
        ('Saudi Arabia', 45.0792, 23.8859),
        ('Somalia', 46.1996, 5.1521),
        ('Yemen', 48.5164, 15.5527),
        ('Jordan', 36.2384, 30.5852),
        ('Thailand', 100.9925, 15.8700),
        ('Togo', 0.8248, 8.6195),
        ('Morocco', -7.0926, 31.7917)
)
UPDATE events target
SET
    geom = ST_SetSRID(ST_MakePoint(centroid.longitude, centroid.latitude), 4326),
    classification_metadata = COALESCE(target.classification_metadata, '{}'::JSONB)
        || JSONB_BUILD_OBJECT('geolocation_precision', 'country_centroid')
FROM country_centroids centroid
WHERE target.geom IS NULL
  AND LOWER(TRIM(target.country)) = LOWER(centroid.country);
