"""Unit tests for backend/filter.py and backend/monitor.py dry-run."""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

BACKEND_DIR = Path(__file__).resolve().parent
ROOT_DIR = BACKEND_DIR.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from filter import evaluate_post, make_post_id, match_keyword, normalize_text  # noqa: E402
import monitor  # noqa: E402


CONFIG = json.loads((ROOT_DIR / "config" / "groups.json").read_text(encoding="utf-8"))


class FilterTests(unittest.TestCase):
    def test_positive_english_ict_tuition(self) -> None:
        ok, kws = evaluate_post(
            "Need an HSC ICT tutor in Dhanmondi, 3 days/week.",
            CONFIG,
            tuition_only_group=False,
        )
        self.assertTrue(ok)
        self.assertIn("ict", [k.lower() for k in kws])

    def test_positive_bangla_ict_and_nukta_normalization(self) -> None:
        # Uses precomposed ড় (U+09DC) vs decomposed ড় (U+09A1 + U+09BC)
        text = "একাদশ শ্রেণির জন্য বাসায় গিয়ে পড়াতে আইসিটি শিক্ষক দরকার।"
        ok, kws = evaluate_post(text, CONFIG, tuition_only_group=False)
        self.assertTrue(ok)
        self.assertIn("আইসিটি", kws)

        self.assertEqual(normalize_text("\u09dc"), normalize_text("\u09a1\u09bc"))
        self.assertTrue(match_keyword(normalize_text("পড়াতে চাই"), "পড়াতে"))

    def test_ascii_word_boundary_prevents_false_positives(self) -> None:
        text = "Strict tutor needed in Gazipur district. Send picture and prediction notes."
        ok, kws = evaluate_post(text, CONFIG, tuition_only_group=True)
        self.assertFalse(ok)
        self.assertEqual(kws, [])

    def test_non_ict_tuition_rejected(self) -> None:
        ok, _ = evaluate_post(
            "Urgent Math and Physics tutor needed for HSC student.",
            CONFIG,
            tuition_only_group=True,
        )
        self.assertFalse(ok)

    def test_tutor_self_promo_excluded(self) -> None:
        ok, _ = evaluate_post(
            "আমি HSC ICT পড়াতে চাই, টিউশন খুঁজছি।",
            CONFIG,
            tuition_only_group=True,
        )
        self.assertFalse(ok)

    def test_make_post_id_stable(self) -> None:
        id1 = make_post_id({"id": "555"}, "https://fb.com/groups/x")
        id2 = make_post_id({"id": "555"}, "https://fb.com/groups/y")
        self.assertEqual(id1, id2)

        id_url_a = make_post_id(
            {"url": "https://www.facebook.com/groups/g/posts/99?ref=share"},
            "https://www.facebook.com/groups/g",
        )
        id_url_b = make_post_id(
            {"url": "https://www.facebook.com/groups/g/posts/99/"},
            "https://www.facebook.com/groups/g",
        )
        self.assertEqual(id_url_a, id_url_b)

    def test_monitor_dry_run_and_deduplication(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            seen_path = tmp_path / "seen_ids.json"
            data_feed = tmp_path / "data_feed.json"
            docs_feed = tmp_path / "docs_feed.json"
            with (
                mock.patch.object(monitor, "SEEN_PATH", seen_path),
                mock.patch.object(monitor, "DATA_FEED_PATH", data_feed),
                mock.patch.object(monitor, "DOCS_FEED_PATH", docs_feed),
            ):
                rc1 = monitor.run_monitor(dry_run=True)
                self.assertEqual(rc1, 0)
                payload1 = json.loads(docs_feed.read_text(encoding="utf-8"))
                self.assertEqual(payload1["totalPosts"], 2)
                self.assertEqual(len(payload1["posts"]), 2)
                ids = {p["id"] for p in payload1["posts"]}
                self.assertEqual(ids, {"fb-100001", "fb-100002"})

                # Second run must deduplicate cleanly (still 2 posts)
                rc2 = monitor.run_monitor(dry_run=True)
                self.assertEqual(rc2, 0)
                payload2 = json.loads(docs_feed.read_text(encoding="utf-8"))
                self.assertEqual(payload2["totalPosts"], 2)

    def test_default_public_groups_exported_in_feed(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            seen_path = tmp_path / "seen_ids.json"
            data_feed = tmp_path / "data_feed.json"
            docs_feed = tmp_path / "docs_feed.json"
            with (
                mock.patch.object(monitor, "SEEN_PATH", seen_path),
                mock.patch.object(monitor, "DATA_FEED_PATH", data_feed),
                mock.patch.object(monitor, "DOCS_FEED_PATH", docs_feed),
            ):
                rc = monitor.run_monitor(dry_run=True)
                self.assertEqual(rc, 0)
                payload = json.loads(docs_feed.read_text(encoding="utf-8"))
                default_public = payload.get("defaultPublicGroups", [])
                self.assertEqual(len(default_public), 46)
                for item in default_public:
                    self.assertTrue(item.get("name"))
                    self.assertTrue(
                        str(item.get("url", "")).startswith("https://www.facebook.com/groups/")
                    )


if __name__ == "__main__":
    unittest.main()
