import unittest

from app.main import _build_websearch_expression, _quote_websearch_term


class KeywordSearchExpressionTests(unittest.TestCase):
    def test_quotes_multi_word_aliases(self):
        self.assertEqual(
            _quote_websearch_term("improvised explosive device"),
            '"improvised explosive device"',
        )

    def test_removes_embedded_query_quotes(self):
        self.assertEqual(
            _quote_websearch_term('vehicle-borne "IED"'),
            '"vehicle-borne IED"',
        )

    def test_builds_or_expression_for_vocabulary_aliases(self):
        self.assertEqual(
            _build_websearch_expression(["IED", "IEDs", "roadside bomb"]),
            'IED OR IEDs OR "roadside bomb"',
        )

    def test_ignores_blank_aliases(self):
        self.assertEqual(
            _build_websearch_expression(["IED", "  ", ""]),
            "IED",
        )


if __name__ == "__main__":
    unittest.main()
