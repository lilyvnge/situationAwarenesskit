from collections import defaultdict
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Set, Tuple

from .db import get_conn
from .linking_rules import is_linkable_actor_name, is_linkable_weapon_name

LOOKBACK_INTERVAL = "30 days"
LINK_THRESHOLD = 0.48
MIN_CAMPAIGN_EVENTS = 3
RELATIONSHIP_TYPE = "automated_campaign"
LocationClassCounts = Dict[str, Dict[Tuple[str, str], int]]


def _norm(value: Any) -> str:
    return str(value or "").strip().lower()


def _actor_ids(event: Dict[str, Any]) -> Set[int]:
    participant_ids = event.get("participant_actor_ids") or []
    participant_names = event.get("participant_actor_names") or []
    if participant_ids:
        return {
            actor_id
            for actor_id, name in zip(participant_ids, participant_names)
            if actor_id is not None and is_linkable_actor_name(name)
        }

    actors = [
        (event.get("actor_initiator_id"), event.get("actor_initiator_name")),
        (event.get("actor_target_id"), event.get("actor_target_name")),
    ]
    return {actor_id for actor_id, name in actors if actor_id is not None and is_linkable_actor_name(name)}


def _hours_between(left: Optional[datetime], right: Optional[datetime]) -> Optional[float]:
    if not left or not right:
        return None
    if left.tzinfo is None:
        left = left.replace(tzinfo=timezone.utc)
    if right.tzinfo is None:
        right = right.replace(tzinfo=timezone.utc)
    return abs((left - right).total_seconds()) / 3600


def _location_score(left: Dict[str, Any], right: Dict[str, Any]) -> float:
    left_city = _norm(left.get("city"))
    right_city = _norm(right.get("city"))
    if left_city and left_city == right_city:
        return 1.0

    left_state = _norm(left.get("state") or left.get("admin1"))
    right_state = _norm(right.get("state") or right.get("admin1"))
    left_has_city = bool(left_city)
    right_has_city = bool(right_city)
    if (not left_has_city or not right_has_city) and left_state and left_state == right_state:
        return 0.78
    return 0.0


def _shared_location_scope(left: Dict[str, Any], right: Dict[str, Any]) -> Optional[Tuple[str, str]]:
    left_city = _norm(left.get("city"))
    right_city = _norm(right.get("city"))
    if left_city and left_city == right_city:
        return "city", left_city

    left_state = _norm(left.get("state") or left.get("admin1"))
    right_state = _norm(right.get("state") or right.get("admin1"))
    if (not left_city or not right_city) and left_state and left_state == right_state:
        return "admin1", left_state
    return None


def _build_location_class_counts(events: List[Dict[str, Any]]) -> LocationClassCounts:
    counts: LocationClassCounts = {"city": defaultdict(int), "admin1": defaultdict(int)}
    for event in events:
        event_class = _norm(event.get("event_class"))
        if not event_class:
            continue
        city = _norm(event.get("city"))
        admin1 = _norm(event.get("state") or event.get("admin1"))
        if city:
            counts["city"][(city, event_class)] += 1
        if admin1:
            counts["admin1"][(admin1, event_class)] += 1
    return counts


def _location_class_concentration(
    left: Dict[str, Any],
    right: Dict[str, Any],
    counts: Optional[LocationClassCounts],
) -> Tuple[float, int]:
    event_class = _norm(left.get("event_class"))
    if not counts or not event_class or event_class != _norm(right.get("event_class")):
        return 0.0, 0

    shared_scope = _shared_location_scope(left, right)
    if not shared_scope:
        return 0.0, 0

    scope, location = shared_scope
    matching_events = counts[scope].get((location, event_class), 0)
    if matching_events < 3:
        return 0.0, matching_events

    # Three matching events establish a pattern; five or more receive the full boost.
    return min(1.0, 0.6 + ((matching_events - 3) * 0.2)), matching_events


def _weapon_score(left: Dict[str, Any], right: Dict[str, Any]) -> float:
    left_system = _norm(left.get("weapon_system"))
    right_system = _norm(right.get("weapon_system"))
    if left_system and left_system == right_system and is_linkable_weapon_name(left_system):
        return 1.0

    left_category = _norm(left.get("weapon_category"))
    right_category = _norm(right.get("weapon_category"))
    if left_category and left_category == right_category and is_linkable_weapon_name(left_category):
        return 0.72
    return 0.0


def _time_score(left: Dict[str, Any], right: Dict[str, Any]) -> float:
    hours = _hours_between(left.get("started_at"), right.get("started_at"))
    if hours is None:
        return 0.0
    if hours <= 3:
        return 1.0
    if hours <= 8:
        return 0.82
    if hours <= 16:
        return 0.58
    if hours <= 24:
        return 0.35
    return 0.0


def score_event_pair(
    left: Dict[str, Any],
    right: Dict[str, Any],
    location_class_counts: Optional[LocationClassCounts] = None,
) -> Tuple[float, List[str], int]:
    reasons: List[str] = []

    actor_overlap = _actor_ids(left) & _actor_ids(right)
    actor_score = 1.0 if actor_overlap else 0.0
    if actor_overlap:
        reasons.append("shared_actor")

    location_score = _location_score(left, right)
    if location_score:
        reasons.append("location")

    weapon_score = _weapon_score(left, right)
    if weapon_score:
        reasons.append("weapon")

    time_score = _time_score(left, right)
    if time_score:
        reasons.append("time")

    same_event_class = bool(_norm(left.get("event_class"))) and _norm(left.get("event_class")) == _norm(right.get("event_class"))
    class_score = 1.0 if same_event_class else 0.0
    if same_event_class:
        reasons.append("event_class")

    concentration_score, location_class_count = _location_class_concentration(
        left,
        right,
        location_class_counts,
    )
    if concentration_score:
        reasons.append("location_class_cluster")

    score = (
        (actor_score * 0.24)
        + (location_score * 0.26)
        + (weapon_score * 0.12)
        + (time_score * 0.08)
        + (class_score * 0.10)
        + (concentration_score * 0.20)
    )
    return round(min(score, 1.0), 3), reasons, location_class_count


def _connected_components(event_ids: Set[int], edges: List[Tuple[int, int]]) -> List[List[int]]:
    graph: Dict[int, Set[int]] = defaultdict(set)
    for left_id, right_id in edges:
        graph[left_id].add(right_id)
        graph[right_id].add(left_id)

    seen: Set[int] = set()
    components: List[List[int]] = []
    for event_id in event_ids:
        if event_id in seen:
            continue
        stack = [event_id]
        seen.add(event_id)
        component = []
        while stack:
            current = stack.pop()
            component.append(current)
            for neighbor in graph[current]:
                if neighbor not in seen:
                    seen.add(neighbor)
                    stack.append(neighbor)
        if len(component) > 1:
            components.append(sorted(component))
    return components


def build_campaign_event_links(actor: str = "system") -> Dict[str, Any]:
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT
                    e.id,
                    e.event_class,
                    e.country,
                    e.admin1,
                    COALESCE(e.state, e.admin1) AS state,
                    e.city,
                    e.started_at,
                    e.actor_initiator_id,
                    e.actor_target_id,
                    ai.name AS actor_initiator_name,
                    at.name AS actor_target_name,
                    participants.actor_ids AS participant_actor_ids,
                    participants.actor_names AS participant_actor_names,
                    e.weapon_system,
                    e.weapon_category,
                    ST_X(e.geom) AS lon,
                    ST_Y(e.geom) AS lat
                FROM events e
                LEFT JOIN actors ai ON ai.id = e.actor_initiator_id
                LEFT JOIN actors at ON at.id = e.actor_target_id
                LEFT JOIN LATERAL (
                    SELECT
                        ARRAY_AGG(participant.actor_id ORDER BY participant.id) AS actor_ids,
                        ARRAY_AGG(actor.name ORDER BY participant.id) AS actor_names
                    FROM event_actor_participants participant
                    JOIN actors actor ON actor.id = participant.actor_id
                    WHERE participant.event_id = e.id
                ) participants ON TRUE
                WHERE COALESCE(e.started_at, e.created_at) >= NOW() - %(lookback_interval)s::interval
                ORDER BY COALESCE(e.started_at, e.created_at) DESC, e.id DESC
                """,
                {"lookback_interval": LOOKBACK_INTERVAL},
            )
            events = list(cur.fetchall())
            location_class_counts = _build_location_class_counts(events)

            inserted_links: List[Dict[str, Any]] = []
            qualifying_edges: List[Tuple[int, int]] = []
            qualifying_edge_keys: Set[Tuple[int, int]] = set()
            for index, left in enumerate(events):
                for right in events[index + 1 :]:
                    confidence, reasons, location_class_count = score_event_pair(
                        left,
                        right,
                        location_class_counts,
                    )
                    if confidence < LINK_THRESHOLD:
                        continue

                    left_id, right_id = sorted((left["id"], right["id"]))
                    qualifying_edge_keys.add((left_id, right_id))
                    cur.execute(
                        """
                        INSERT INTO event_links (
                            event_id_1,
                            event_id_2,
                            relationship_type,
                            link_confidence,
                            created_by,
                            status,
                            notes
                        )
                        VALUES (
                            %(event_id_1)s,
                            %(event_id_2)s,
                            %(relationship_type)s,
                            %(link_confidence)s,
                            %(created_by)s,
                            'proposed',
                            %(notes)s
                        )
                        ON CONFLICT (event_id_1, event_id_2, relationship_type)
                        DO UPDATE SET
                            link_confidence = EXCLUDED.link_confidence,
                            notes = EXCLUDED.notes
                        RETURNING id, status
                        """,
                        {
                            "event_id_1": left_id,
                            "event_id_2": right_id,
                            "relationship_type": RELATIONSHIP_TYPE,
                            "link_confidence": confidence,
                            "created_by": actor,
                            "notes": (
                                f"auto_score={confidence}; factors={','.join(reasons)}; "
                                f"location_class_count={location_class_count}"
                            ),
                        },
                    )
                    link_row = cur.fetchone()
                    if link_row["status"] != "rejected":
                        qualifying_edges.append((left_id, right_id))
                    inserted_links.append(
                        {
                            "id": link_row["id"],
                            "event_id_1": left_id,
                            "event_id_2": right_id,
                            "link_confidence": confidence,
                            "factors": reasons,
                            "location_class_count": location_class_count,
                            "status": link_row["status"],
                        }
                    )

            event_ids = {event["id"] for event in events}
            stale_links_removed = 0
            if event_ids:
                cur.execute(
                    """
                    SELECT id, event_id_1, event_id_2
                    FROM event_links
                    WHERE relationship_type = %(relationship_type)s
                      AND status = 'proposed'
                      AND event_id_1 = ANY(%(event_ids)s)
                      AND event_id_2 = ANY(%(event_ids)s)
                    """,
                    {"relationship_type": RELATIONSHIP_TYPE, "event_ids": list(event_ids)},
                )
                stale_link_ids = [
                    row["id"]
                    for row in cur.fetchall()
                    if (row["event_id_1"], row["event_id_2"]) not in qualifying_edge_keys
                ]
                if stale_link_ids:
                    cur.execute(
                        "DELETE FROM event_links WHERE id = ANY(%(link_ids)s)",
                        {"link_ids": stale_link_ids},
                    )
                    stale_links_removed = len(stale_link_ids)

            components = [
                component
                for component in _connected_components(event_ids, qualifying_edges)
                if len(component) >= MIN_CAMPAIGN_EVENTS
            ]

            campaign_assignments: List[Dict[str, Any]] = []
            for component in components:
                cur.execute(
                    """
                    SELECT campaign_id
                    FROM campaign_events
                    WHERE event_id = ANY(%(event_ids)s)
                    ORDER BY campaign_id
                    LIMIT 1
                    """,
                    {"event_ids": component},
                )
                campaign_row = cur.fetchone()

                if campaign_row:
                    campaign_id = campaign_row["campaign_id"]
                    created = False
                else:
                    cur.execute(
                        """
                        INSERT INTO campaigns (name, description, status)
                        VALUES (%(name)s, %(description)s, 'active')
                        RETURNING id
                        """,
                        {
                            "name": f"Auto Campaign {datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M UTC')}",
                            "description": f"Automated campaign cluster from {len(component)} linked events in the last {LOOKBACK_INTERVAL}.",
                        },
                    )
                    campaign_id = cur.fetchone()["id"]
                    created = True

                for event_id in component:
                    cur.execute(
                        """
                        INSERT INTO campaign_events (campaign_id, event_id)
                        VALUES (%(campaign_id)s, %(event_id)s)
                        ON CONFLICT DO NOTHING
                        """,
                        {"campaign_id": campaign_id, "event_id": event_id},
                    )

                campaign_assignments.append(
                    {
                        "campaign_id": campaign_id,
                        "created": created,
                        "event_ids": component,
                    }
                )

            cur.execute(
                """
                INSERT INTO audit_log (entity_type, entity_id, action, actor, details)
                VALUES ('campaign', 0, 'campaign_linking_run', %(actor)s, %(details)s)
                """,
                {
                    "actor": actor,
                    "details": (
                        f"events={len(events)}; links={len(inserted_links)}; "
                        f"stale_links_removed={stale_links_removed}; "
                        f"campaign_clusters={len(campaign_assignments)}"
                    ),
                },
            )

        conn.commit()

    return {
        "events_considered": len(events),
        "lookback_interval": LOOKBACK_INTERVAL,
        "links_upserted": len(inserted_links),
        "stale_links_removed": stale_links_removed,
        "campaign_clusters": len(campaign_assignments),
        "links": inserted_links,
        "campaigns": campaign_assignments,
    }
