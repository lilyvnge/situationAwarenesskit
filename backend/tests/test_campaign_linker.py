import unittest
import sys
from types import ModuleType

db_stub = ModuleType("app.db")
db_stub.get_conn = lambda: None
sys.modules.setdefault("app.db", db_stub)
from app.campaign_linker import _build_location_class_counts, score_event_pair


def event(event_id, *, event_class="military_kinetic", city=None, state="Kitui County"):
    return {
        "id": event_id,
        "event_class": event_class,
        "city": city,
        "state": state,
    }


class LocationClassScoringTests(unittest.TestCase):
    def test_canonical_participant_ids_drive_actor_overlap(self):
        left = {**event(1, city="Bosaso"), **{
            "participant_actor_ids": [501, 502],
            "participant_actor_names": ["Puntland Security Force (PSF)", "Puntland Government Forces"],
        }}
        right = {**event(2, city="Garowe"), **{
            "participant_actor_ids": [501],
            "participant_actor_names": ["Puntland Security Force (PSF)"],
        }}

        score, factors, _ = score_event_pair(left, right)

        self.assertEqual(score, 0.34)
        self.assertIn("shared_actor", factors)

    def test_three_same_city_same_class_events_reach_link_threshold(self):
        events = [event(index, city="Mwingi") for index in range(1, 4)]

        score, factors, matching_count = score_event_pair(
            events[0],
            events[1],
            _build_location_class_counts(events),
        )

        self.assertEqual(score, 0.48)
        self.assertEqual(matching_count, 3)
        self.assertIn("location_class_cluster", factors)

    def test_two_same_city_events_do_not_receive_concentration_boost(self):
        events = [event(1, city="Mwingi"), event(2, city="Mwingi")]

        score, factors, matching_count = score_event_pair(
            events[0],
            events[1],
            _build_location_class_counts(events),
        )

        self.assertEqual(score, 0.36)
        self.assertEqual(matching_count, 2)
        self.assertNotIn("location_class_cluster", factors)

    def test_admin1_cluster_requires_additional_corroboration(self):
        events = [
            event(1),
            event(2, city="Mwingi"),
            event(3, city="Kitui"),
        ]

        score, factors, matching_count = score_event_pair(
            events[0],
            events[1],
            _build_location_class_counts(events),
        )

        self.assertEqual(score, 0.423)
        self.assertEqual(matching_count, 3)
        self.assertIn("location_class_cluster", factors)

    def test_different_cities_in_same_admin1_do_not_match_when_both_are_known(self):
        events = [event(1, city="Mwingi"), event(2, city="Kitui"), event(3, city="Mutomo")]

        score, factors, matching_count = score_event_pair(
            events[0],
            events[1],
            _build_location_class_counts(events),
        )

        self.assertEqual(score, 0.1)
        self.assertEqual(matching_count, 0)
        self.assertNotIn("location", factors)


if __name__ == "__main__":
    unittest.main()
