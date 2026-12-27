"""Unit tests for backend/filter.py and backend/monitor.py."""

from __future__ import annotations

import json
import os
import sys
import tempfile
import unittest
import urllib.error
from datetime import datetime, timezone
from pathlib import Path
from unittest import mock

BACKEND_DIR = Path(__file__).resolve().parent
ROOT_DIR = BACKEND_DIR.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from filter import (  # noqa: E402
    evaluate_post,
    extract_salary_bdt,
    extract_tuition_items,
    is_class_8_item,
    is_female_only,
    make_item_fingerprint,
    make_post_id,
    match_keyword,
    normalize_text,
)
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
        text = "একাদশ শ্রেণির জন্য বাসায় গিয়ে পড়াতে আইসিটি শিক্ষক দরকার।"
        ok, kws = evaluate_post(text, CONFIG, tuition_only_group=False)
        self.assertTrue(ok)
        self.assertIn("আইসিটি", kws)

        self.assertEqual(normalize_text("\u09dc"), normalize_text("\u09a1\u09bc"))
        self.assertTrue(match_keyword(normalize_text("পড়াতে চাই"), "পড়াতে"))

    def test_nfkc_normalizes_bold_unicode_fonts(self) -> None:
        bold = "1. 🔵 মিরপুর (𝑴𝒂𝒍𝒆) — 𝗦𝗧𝗗-𝟴, Physics, Chemistry, BM — 4D — Nego."
        ok, tags = evaluate_post(bold, CONFIG, tuition_only_group=True)
        self.assertTrue(ok)
        self.assertIn("Class 8", tags)
        self.assertIn("Science", tags)

    def test_ascii_word_boundary_prevents_false_positives(self) -> None:
        text = "Strict tutor needed in Gazipur district. Send picture and prediction notes."
        ok, kws = evaluate_post(text, CONFIG, tuition_only_group=True)
        self.assertFalse(ok)
        self.assertEqual(kws, [])

    def test_non_ict_non_class8_rejected(self) -> None:
        ok, _ = evaluate_post(
            "Urgent Math and Physics tutor needed for HSC student.",
            CONFIG,
            tuition_only_group=True,
        )
        self.assertFalse(ok)

    def test_tutor_self_promo_excluded(self) -> None:
        for txt in (
            "আমি HSC ICT পড়াতে চাই, টিউশন খুঁজছি।",
            "জানুয়ারি থেকে আমার টিউশন প্রয়োজন। ক্লাস ৬-৮ বিজ্ঞান, ICT পড়াতে পারবো।",
        ):
            ok, _ = evaluate_post(txt, CONFIG, tuition_only_group=True)
            self.assertFalse(ok, f"Should exclude self-promo: {txt}")

    def test_female_only_excluded_but_male_and_mixed_allowed(self) -> None:
        self.assertTrue(is_female_only("Female Tutor Needed. Class 11, ICT."))
        self.assertTrue(is_female_only("Wanted Teacher: Famele\nSubject: ICT"))
        self.assertTrue(is_female_only("শিক্ষক: মহিলা (ইংলিশ মিডিয়াম)"))
        self.assertTrue(is_female_only("Class 8, Math, Science, 6k", section_gender="female"))

        # Allowed: Male / Male-Female / Male tutor for female student
        self.assertFalse(is_female_only("Male/Female Tutor Needed. Class 8 Math 6k"))
        self.assertFalse(is_female_only("EV expert Male/Lady tutor need! Class 8 Sci 6k"))
        self.assertFalse(
            is_female_only("Male Tutor Wanted\nNumber of Students: 1 (Female)\nSubject: ICT")
        )
        self.assertFalse(
            is_female_only("Class-11 (BM+মেয়ে) -> ICT\nMale Tutor Needed")
        )

    def test_class8_rules_subject_and_salary(self) -> None:
        # Class 8 Math/Science >= 5k -> KEEP
        ok, tags = evaluate_post(
            "Male Tutor | Class 8 (BM) | Math, Science | 5k", CONFIG
        )
        self.assertTrue(ok)
        self.assertIn("Class 8", tags)

        # Class 8 range 4k-5k has max 5k -> KEEP (BM)
        ok, _ = evaluate_post(
            "Male Tutor | Class 8 (BM) | Math, Science | 4k-5k", CONFIG
        )
        self.assertTrue(ok)

        # Class 8 EM / EV / Cambridge / Edexcel / Math B -> REJECT
        for em_ev_post in (
            "Male Tutor | Class 8 (EV) | Math, Science | 6k",
            "Male Tutor | Grade 8 (EM) | Physics & Chemistry | 7k",
            "Male Tutor | STD 8 cambrige science All | 8000",
            "Male Tutor | STD 8 Edexell Physics+Chemistry | 8000",
            "Male Tutor | Class 8 | Math B+pure math | 8000",
            "Male Tutor | Class 8 (BM) | Math, Science, 6k [SECTION_EM]",
        ):
            ok, _ = evaluate_post(em_ev_post, CONFIG)
            self.assertFalse(ok, f"Should reject Class 8 EM/EV: {em_ev_post}")

        # Class 8 with English / Eng subject -> REJECT
        for eng_post in (
            "Male Tutor | Class 8 (BM) | Eng, Math | 6k",
            "Male Tutor | Class 8 (BM) | Math, Science, English | 5.5k",
            "Male Tutor | Class 8 (BM) | গণিত, বিজ্ঞান, ইংরেজি | 6k",
        ):
            ok, _ = evaluate_post(eng_post, CONFIG)
            self.assertFalse(ok, f"Should reject Class 8 with English/Eng subject: {eng_post}")

        # Class 8 BM Math/Science with English Dept tutor background -> KEEP!
        ok, _ = evaluate_post(
            "Male (DU English Dept) | Class 8 (BM) | Sub: Math, Science | 6k", CONFIG
        )
        self.assertTrue(ok)

        # Class 8 salary < 5k -> REJECT
        ok, _ = evaluate_post(
            "Male Tutor | Class 8 (BM) | Math, Science | 4k", CONFIG
        )
        self.assertFalse(ok)
        ok, _ = evaluate_post(
            "Male Tutor | Class 8 (BM) | Math, ICT, Science | 4.5k", CONFIG
        )
        self.assertFalse(ok)

        # Class 8 salary missing / negotiable -> KEEP
        ok, _ = evaluate_post(
            "Male Tutor | STD-8 | Physics, Chemistry | Nego.", CONFIG
        )
        self.assertTrue(ok)
        ok, _ = evaluate_post(
            "Male Tutor | Class 8 | Math & Science | 3 days/week", CONFIG
        )
        self.assertTrue(ok)

        # Class 8 English-only -> REJECT even if >= 5k
        ok, _ = evaluate_post(
            "Male Tutor | Class 8 | English | 5k", CONFIG
        )
        self.assertFalse(ok)

        # Class 8 Social Science (not real science!) -> REJECT
        ok, _ = evaluate_post(
            "Male Tutor | Class 8 | Bangla, Social Science, Religion | 6k", CONFIG
        )
        self.assertFalse(ok)

        # Tutor Science background with English-only subject -> REJECT
        ok, _ = evaluate_post(
            "Male (DU Science DPT) | Class 8 (BM) | Subject: English | 6k", CONFIG
        )
        self.assertFalse(ok)

        # Negated subjects ("without Math, Science, ICT") -> REJECT
        ok, _ = evaluate_post(
            "Male Tutor | Class 6 | Bangla | All without Math, Science, ICT | 5k",
            CONFIG,
        )
        self.assertFalse(ok)

        # Non-Class-8 ICT-only -> KEEP
        ok, tags = evaluate_post(
            "Male Tutor | Class 11 | Bangla | Sub: ICT | 4k", CONFIG
        )
        self.assertTrue(ok)
        self.assertIn("ICT Only", tags)

        # Pure ICT pipe-delimited (medium column Bangla must NOT reject ICT-only)
        ok, _ = evaluate_post(
            "📌 34999 | Mirpur | Male Tutor | Class 11 | Bangla | ICT | 3d | 4k",
            CONFIG,
        )
        self.assertTrue(ok)

        # Non-Class-8 mixed ICT + other subjects -> REJECT when ict_only_strict is True
        for mixed in (
            "Male Tutor | Class 11 | ICT, English | 4k",
            "Male Tutor | Class 12 | Sub: H.Math, ICT | 5k",
            "Male Tutor | Class 10 | Sub: Math, Physics, ICT | 6k",
            "Male Tutor | Class 6 | Bangla, BGS, ICT | 5k",
            "Male Tutor | Class 12 | Bangla | English, Biology, ICT | 3-4d | Nego",
        ):
            ok, _ = evaluate_post(mixed, CONFIG)
            self.assertFalse(ok, f"Should reject mixed non-Class-8 ICT: {mixed}")

        # Salary extractor ignores phone numbers
        self.assertEqual(
            extract_salary_bdt("Class 8 Math Nego. WhatsApp: 01715581458"), (None, None)
        )
        self.assertEqual(extract_salary_bdt("16,000tk/4D"), (16000, 16000))
        self.assertEqual(extract_salary_bdt("Salary: ৳5,500"), (5500, 5500))
        self.assertEqual(extract_salary_bdt("4D/8k"), (8000, 8000))
        self.assertTrue(is_class_8_item("শ্রেণি: ৮ম, গণিত, ৬০০০ টাকা"))
        self.assertFalse(is_class_8_item("Class 6-8 all subjects"))

    def test_bulk_post_splits_only_preferred_lines_and_respects_section_gender(self) -> None:
        bulk_post = (
            "20 টা টিউশন 🔴 Female Tutor জন্য\n"
            "WhatsApp: 01700112233\n"
            "🔴 #পল্লবী | Code- DH-1097 | Cls- 8 (EV) → All Subjects | D- 4 | Tk– 6k\n"
            "🔴 #উত্তরা | Code- DH-1098 | Cls- 11 (BM) → ICT | D- 3 | Tk– 5k\n"
            "\n"
            "35 টা টিউশন 🟢 Male Tutor জন্য\n"
            "🟢 #খিলগাঁও | Code- DH-2001 | Cls- 8 (BM) → English | D- 3 | Tk– 5k\n"
            "🟢 #বনশ্রী | Code- DH-2002 | Cls- 8 (BM) → Math, Science | D- 4 | Tk– 7k\n"
            "🟢 #মালিবাগ | Code- DH-2003 | Cls- 11 (BM) → ICT | D- 3 | Tk– 4k\n"
        )
        items = extract_tuition_items(bulk_post)
        kept = [
            txt
            for txt, sg in items
            if evaluate_post(txt, CONFIG, tuition_only_group=True, section_gender=sg)[0]
        ]
        self.assertEqual(len(kept), 2)
        self.assertIn("DH-2002", kept[0])
        self.assertIn("01700112233", kept[0])
        self.assertIn("DH-2003", kept[1])

    def test_numbered_high_salary_post_splits_female_from_male(self) -> None:
        post = (
            "16. 📚 EM Background Female Tutor Wanted – 📍 কাফরুল, মিরপুর\n"
            "Class :➜ Std 6\n"
            "Subject :➜ Math, Science & ICT\n"
            "Teacher :➜ Female\n"
            "Salary :➜ 7,000 BDT\n"
            "Tuition ID :➜ 765\n"
            "17. 📚 Male Tutor Wanted – 📍 মিরপুর ১২\n"
            "Class :➜ Class 9\n"
            "Subject :➜ General Math\n"
            "Teacher :➜ Male\n"
            "Salary :➜ 5,000 BDT\n"
            "Tuition ID :➜ 735\n"
        )
        items = extract_tuition_items(post)
        self.assertEqual(len(items), 2)
        kept = [
            txt
            for txt, sg in items
            if evaluate_post(txt, CONFIG, tuition_only_group=True, section_gender=sg)[0]
        ]
        self.assertEqual(kept, [])

    def test_cross_post_fingerprint_ignores_formatting(self) -> None:
        a = "**👉Tuition 24Dec3606-26: Class 11**\nSubject: ICT\nSalary: 5k\nWhatsApp: 01711111111"
        b = "👉Tuition 24Dec3606-26: Class 11 Subject: ICT Salary: 5k Inbox: 01822222222"
        self.assertEqual(make_item_fingerprint(a), make_item_fingerprint(b))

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

    def test_monitor_dry_run_and_cross_post_deduplication(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            seen_path = tmp_path / "seen_ids.json"
            fp_path = tmp_path / "seen_fingerprints.json"
            data_feed = tmp_path / "data_feed.json"
            docs_feed = tmp_path / "docs_feed.json"
            with (
                mock.patch.object(monitor, "SEEN_PATH", seen_path),
                mock.patch.object(monitor, "SEEN_FINGERPRINTS_PATH", fp_path),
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

                # Same post text under a brand new FB post ID (cross-post) must be skipped
                cross_posts = [
                    {
                        "id": "999999",
                        "groupName": "Another Group",
                        "groupUrl": "https://www.facebook.com/groups/other",
                        "url": "https://www.facebook.com/groups/other/posts/999999",
                        "time": "2026-12-25T05:30:00Z",
                        "text": "Urgent Home Tutor needed for HSC 2nd year student. Subject: ICT (HTML & C Programming). Area: Farmgate, Dhaka. 3 days/week, salary 6500 BDT.",
                    }
                ]
                cross_file = tmp_path / "cross.json"
                cross_file.write_text(json.dumps(cross_posts), encoding="utf-8")
                with mock.patch.object(monitor, "SAMPLE_PATH", cross_file):
                    rc3 = monitor.run_monitor(dry_run=True)
                    self.assertEqual(rc3, 0)
                    payload3 = json.loads(docs_feed.read_text(encoding="utf-8"))
                    self.assertEqual(payload3["totalPosts"], 2)

    def test_compute_since_cutoff_window(self) -> None:
        now = datetime(2026, 12, 25, 9, 0, 0, tzinfo=timezone.utc)
        # Normal 4-hour gap (11 AM -> 3 PM BDT): applies 15-min overlap buffer
        cutoff = monitor.compute_since_cutoff("2026-12-25T05:00:00Z", now_dt=now)
        self.assertEqual(cutoff.strftime("%Y-%m-%dT%H:%M:%SZ"), "2026-12-25T04:45:00Z")
        # Overnight 13-hour gap (10 PM -> 11 AM BDT)
        cutoff_night = monitor.compute_since_cutoff("2026-12-24T20:00:00Z", now_dt=now)
        self.assertEqual(cutoff_night.strftime("%Y-%m-%dT%H:%M:%SZ"), "2026-12-24T19:45:00Z")
        # Clamped to max 24h if stale
        cutoff_stale = monitor.compute_since_cutoff("2026-12-20T00:00:00Z", now_dt=now)
        self.assertEqual(cutoff_stale.strftime("%Y-%m-%dT%H:%M:%SZ"), "2026-12-24T09:00:00Z")
        # Clamped to min 1h if just ran
        cutoff_recent = monitor.compute_since_cutoff("2026-12-25T08:50:00Z", now_dt=now)
        self.assertEqual(cutoff_recent.strftime("%Y-%m-%dT%H:%M:%SZ"), "2026-12-25T08:00:00Z")

    def test_brightdata_normalization_and_ndjson(self) -> None:
        ndjson = (
            '{"post_id":"bd-777","group_name":"Banasree Tuition","input":{"url":"https://www.facebook.com/groups/376879653900412/"},'
            '"content":"Male Tutor | Class 11 | Sub: ICT | 5k","date_posted":"2026-12-26T18:00:00.000Z",'
            '"post_url":"https://www.facebook.com/groups/376879653900412/posts/777"}\n'
            '{"input":{"url":"https://www.facebook.com/groups/bad/"},"error":"not found"}\n'
        )
        rows = monitor.parse_json_or_ndjson(ndjson)
        self.assertEqual(len(rows), 1)
        row = rows[0]
        gurl = monitor.extract_group_url(row)
        self.assertEqual(gurl, "https://www.facebook.com/groups/376879653900412/")
        self.assertEqual(make_post_id(row, gurl), "fb-bd-777")
        self.assertEqual(monitor.extract_post_text(row), "Male Tutor | Class 11 | Sub: ICT | 5k")
        self.assertEqual(monitor.extract_published_at(row), "2026-12-26T18:00:00.000Z")

        # Standard JSON array input also works
        arr_rows = monitor.parse_json_or_ndjson(json.dumps([row]))
        self.assertEqual(len(arr_rows), 1)

    def test_resolve_provider_order_failover_and_rotate(self) -> None:
        cfg_failover = {"scraper": {"mode": "failover", "providers": ["brightdata", "apify"]}}
        with mock.patch.dict(os.environ, {"SCRAPER_MODE": ""}, clear=False):
            self.assertEqual(
                monitor.resolve_provider_order(cfg_failover, {"brightdata": True, "apify": True}),
                ["brightdata", "apify"],
            )
            self.assertEqual(
                monitor.resolve_provider_order(cfg_failover, {"brightdata": False, "apify": True}),
                ["apify"],
            )

        cfg_rotate = {"scraper": {"mode": "rotate", "providers": ["brightdata", "apify"]}}
        day_a = datetime(2026, 12, 26, 5, 0, tzinfo=timezone.utc)
        day_b = datetime(2026, 12, 27, 5, 0, tzinfo=timezone.utc)
        with mock.patch.dict(os.environ, {"SCRAPER_MODE": ""}, clear=False):
            order_a = monitor.resolve_provider_order(
                cfg_rotate, {"brightdata": True, "apify": True}, now_dt=day_a
            )
            order_b = monitor.resolve_provider_order(
                cfg_rotate, {"brightdata": True, "apify": True}, now_dt=day_b
            )
            self.assertEqual(len(order_a), 2)
            self.assertEqual(len(order_b), 2)
            self.assertNotEqual(order_a[0], order_b[0])

        cfg_multi = {
            "scraper": {
                "mode": "rotate",
                "providers": ["brightdata", "apify", "socialapis", "scrapecreators"],
            }
        }
        day_c = datetime(2026, 12, 28, 5, 0, tzinfo=timezone.utc)
        avail_multi = {
            "brightdata": True,
            "apify": True,
            "socialapis": True,
            "scrapecreators": False,
        }
        with mock.patch.dict(os.environ, {"SCRAPER_MODE": ""}, clear=False):
            m_a = monitor.resolve_provider_order(cfg_multi, avail_multi, now_dt=day_a)
            m_b = monitor.resolve_provider_order(cfg_multi, avail_multi, now_dt=day_b)
            m_c = monitor.resolve_provider_order(cfg_multi, avail_multi, now_dt=day_c)
            self.assertEqual(len(m_a), 3)
            self.assertEqual({m_a[0], m_b[0], m_c[0]}, {"brightdata", "apify", "socialapis"})

    def test_live_failover_brightdata_402_to_apify(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            seen_path = tmp_path / "seen_ids.json"
            fp_path = tmp_path / "seen_fingerprints.json"
            last_run_path = tmp_path / "last_run.json"
            data_feed = tmp_path / "data_feed.json"
            docs_feed = tmp_path / "docs_feed.json"
            apify_sample = [
                {
                    "id": "apify-901",
                    "groupName": "Banasree Tuition",
                    "groupUrl": "https://www.facebook.com/groups/376879653900412/",
                    "url": "https://www.facebook.com/groups/376879653900412/posts/901",
                    "time": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                    "text": "Male Tutor Needed | Class 11 | Sub: ICT | Salary: 6k",
                }
            ]
            err_402 = urllib.error.HTTPError(
                "https://api.brightdata.com/datasets/v3/trigger",
                402,
                "Payment Required",
                {},
                None,
            )
            with (
                mock.patch.dict(
                    os.environ,
                    {
                        "BRIGHTDATA_API_TOKEN": "bd-test",
                        "APIFY_TOKEN": "ap-test",
                        "SCRAPER_MODE": "failover",
                    },
                    clear=False,
                ),
                mock.patch.object(monitor, "SEEN_PATH", seen_path),
                mock.patch.object(monitor, "SEEN_FINGERPRINTS_PATH", fp_path),
                mock.patch.object(monitor, "LAST_RUN_PATH", last_run_path),
                mock.patch.object(monitor, "DATA_FEED_PATH", data_feed),
                mock.patch.object(monitor, "DOCS_FEED_PATH", docs_feed),
                mock.patch.object(monitor, "fetch_brightdata_posts", side_effect=err_402) as mock_bd,
                mock.patch.object(monitor, "fetch_apify_posts", return_value=apify_sample) as mock_ap,
            ):
                rc = monitor.run_monitor(dry_run=False)
                self.assertEqual(rc, 0)
                mock_bd.assert_called_once()
                mock_ap.assert_called_once()
                feed_out = json.loads(docs_feed.read_text(encoding="utf-8"))
                self.assertEqual(feed_out["totalPosts"], 1)
                self.assertEqual(feed_out["posts"][0]["id"], "fb-apify-901")
                last_run = json.loads(last_run_path.read_text(encoding="utf-8"))
                self.assertEqual(last_run["provider_used"], "apify")
                self.assertTrue(any("402" in e for e in last_run["provider_errors"]))

    def test_parse_telegram_channel_html(self) -> None:
        sample_html = (
            '<div class="tgme_widget_message" data-post="dhaka_tuition/123">'
            '<div class="tgme_widget_message_text">Male Tutor Needed<br/>Class 11 | Sub: ICT | 5k</div>'
            '<time datetime="2026-12-26T15:00:00+00:00"></time></div>'
        )
        posts = monitor.parse_telegram_channel_html(sample_html, "@dhaka_tuition")
        self.assertEqual(len(posts), 1)
        self.assertEqual(posts[0]["id"], "tg-dhaka_tuition-123")
        self.assertEqual(posts[0]["url"], "https://t.me/dhaka_tuition/123")
        self.assertEqual(posts[0]["source"], "telegram_channel")
        self.assertIn("Sub: ICT", posts[0]["text"])
        self.assertEqual(posts[0]["publishedAt"], "2026-12-26T15:00:00+00:00")

    def test_brightdata_trigger_includes_start_date(self) -> None:
        calls: list[tuple[str, Any]] = []

        def fake_req(url: str, token: str, payload: Any = None, timeout: int = 60) -> str:
            del token, timeout
            calls.append((url, payload))
            if "/trigger?" in url:
                return json.dumps({"snapshot_id": "snap-123"})
            if "/progress/" in url:
                return json.dumps({"status": "ready"})
            if "/snapshot/" in url:
                return json.dumps(
                    [
                        {
                            "post_id": "bd-55",
                            "Content": "Male Tutor | Class 11 | Sub: ICT | 5k",
                            "Date posted": "2026-12-27T18:00:00.000Z",
                            "input": {"url": "https://www.facebook.com/groups/376879653900412/"},
                        }
                    ]
                )
            raise AssertionError(f"Unexpected URL: {url}")

        with mock.patch.object(monitor, "_brightdata_request", side_effect=fake_req):
            rows = monitor.fetch_brightdata_posts(
                [{"url": "https://www.facebook.com/groups/376879653900412/"}],
                15,
                "bd-token",
                start_date="2026-12-27T15:45:00.000Z",
            )
        self.assertEqual(len(rows), 1)
        self.assertEqual(monitor.extract_post_text(rows[0]), "Male Tutor | Class 11 | Sub: ICT | 5k")
        self.assertEqual(monitor.extract_published_at(rows[0]), "2026-12-27T18:00:00.000Z")
        trigger_payload = calls[0][1]
        self.assertEqual(
            trigger_payload,
            [
                {
                    "url": "https://www.facebook.com/groups/376879653900412/",
                    "num_of_posts": 15,
                    "start_date": "2026-12-27T15:45:00.000Z",
                }
            ],
        )

    def test_new_json_provider_adapters(self) -> None:
        captured: list[tuple[str, dict[str, str]]] = []
        grp = {"name": "Banasree Tuition", "url": "https://www.facebook.com/groups/376879653900412/"}

        class _FakeResp:
            def __init__(self, body: Any) -> None:
                self._raw = json.dumps(body).encode("utf-8")

            def read(self) -> bytes:
                return self._raw

            def __enter__(self) -> "_FakeResp":
                return self

            def __exit__(self, *args: object) -> bool:
                return False

        def fake_urlopen(req: Any, timeout: int = 30) -> _FakeResp:
            del timeout
            hdrs = {k.lower(): v for k, v in req.header_items()}
            captured.append((req.full_url, hdrs))
            if "api.socialapis.io" in req.full_url:
                return _FakeResp(
                    {
                        "posts": [
                            {
                                "id": "sa-1",
                                "message": "Male Tutor | Class 11 | Sub: ICT | 5k",
                                "creation_time": 1766700000,
                            }
                        ]
                    }
                )
            if "api.scrapecreators.com" in req.full_url:
                return _FakeResp(
                    {
                        "results": [
                            {
                                "id": "sc-2",
                                "caption": "Male Tutor | Class 12 | Sub: ICT | 6k",
                                "publish_time": "1766700100",
                            }
                        ]
                    }
                )
            if "api.sociavault.com" in req.full_url:
                return _FakeResp(
                    {
                        "data": {
                            "posts": [
                                {
                                    "id": "sv-3",
                                    "text": "Male Tutor | Class 8 (BM) | Math, Science | 6k",
                                    "publishTime": 1766700200,
                                }
                            ]
                        }
                    }
                )
            if "facebook-scraper3.p.rapidapi.com" in req.full_url:
                return _FakeResp(
                    {
                        "items": [
                            {
                                "id": "ra-4",
                                "body": "Male Tutor | Class 11 | Sub: ICT | 4.5k",
                                "created_time": "2026-12-27T18:00:00Z",
                            }
                        ]
                    }
                )
            raise AssertionError(f"Unexpected URL: {req.full_url}")

        with mock.patch.object(monitor.urllib.request, "urlopen", side_effect=fake_urlopen):
            sa = monitor.fetch_socialapis_group_posts(grp, 15, "sa-tok", after_time="2026-12-27T15:00:00Z")
            sc = monitor.fetch_scrapecreators_group_posts(grp, "sc-tok")
            sv = monitor.fetch_sociavault_group_posts(grp, "sv-tok")
            ra = monitor.fetch_rapidapi_group_posts(grp, "ra-tok")

        self.assertEqual(len(sa), 1)
        self.assertEqual(sa[0]["groupUrl"], grp["url"])
        self.assertEqual(monitor.extract_post_text(sa[0]), "Male Tutor | Class 11 | Sub: ICT | 5k")
        self.assertTrue(monitor.extract_published_at(sa[0]).endswith("Z"))
        self.assertIn("limit=9", captured[0][0])
        self.assertIn("timezone=UTC", captured[0][0])
        self.assertIn("after_time=2026-12-27T15%3A00%3A00Z", captured[0][0])
        self.assertEqual(captured[0][1].get("x-api-token"), "sa-tok")

        self.assertEqual(len(sc), 1)
        self.assertEqual(monitor.extract_post_text(sc[0]), "Male Tutor | Class 12 | Sub: ICT | 6k")
        self.assertTrue(monitor.extract_published_at(sc[0]).endswith("Z"))
        self.assertIn("sort_by=CHRONOLOGICAL", captured[1][0])
        self.assertEqual(captured[1][1].get("x-api-key"), "sc-tok")

        self.assertEqual(len(sv), 1)
        self.assertEqual(monitor.extract_post_text(sv[0]), "Male Tutor | Class 8 (BM) | Math, Science | 6k")
        self.assertTrue(monitor.extract_published_at(sv[0]).endswith("Z"))
        self.assertEqual(captured[2][1].get("x-api-key"), "sv-tok")

        self.assertEqual(len(ra), 1)
        self.assertEqual(monitor.extract_post_text(ra[0]), "Male Tutor | Class 11 | Sub: ICT | 4.5k")
        self.assertEqual(monitor.extract_published_at(ra[0]), "2026-12-27T18:00:00Z")
        self.assertIn("group_id=376879653900412", captured[3][0])
        self.assertEqual(captured[3][1].get("x-rapidapi-key"), "ra-tok")
        self.assertEqual(captured[3][1].get("x-rapidapi-host"), "facebook-scraper3.p.rapidapi.com")

    def test_multi_hop_partial_failover_chain(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            seen_path = tmp_path / "seen_ids.json"
            fp_path = tmp_path / "seen_fingerprints.json"
            last_run_path = tmp_path / "last_run.json"
            data_feed = tmp_path / "data_feed.json"
            docs_feed = tmp_path / "docs_feed.json"
            now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

            err_402 = urllib.error.HTTPError("https://example.com", 402, "Payment Required", {}, None)
            err_429 = urllib.error.HTTPError("https://example.com", 429, "Too Many Requests", {}, None)
            sa_calls = {"n": 0}
            sc_calls: list[str] = []

            def fake_sa(group: dict[str, Any], max_posts: int, token: str, after_time: str = "") -> list[dict[str, Any]]:
                del max_posts, token, after_time
                sa_calls["n"] += 1
                if sa_calls["n"] == 1:
                    return [
                        {
                            "id": "sa-post-1",
                            "groupName": group["name"],
                            "groupUrl": group["url"],
                            "url": f"{group['url']}posts/sa1",
                            "time": now_iso,
                            "text": "Male Tutor Needed | Class 11 | Sub: ICT | Salary: 5k",
                        }
                    ]
                raise err_429

            def fake_sc(group: dict[str, Any], token: str) -> list[dict[str, Any]]:
                del token
                sc_calls.append(group["url"])
                if len(sc_calls) == 1:
                    return [
                        {
                            "id": "sc-post-2",
                            "groupName": group["name"],
                            "groupUrl": group["url"],
                            "url": f"{group['url']}posts/sc2",
                            "time": now_iso,
                            "text": "Male Tutor Needed | Class 8 (BM) | Math, Science | Salary: 6k",
                        }
                    ]
                return []

            env_patch = {
                "BRIGHTDATA_API_TOKEN": "bd-t",
                "APIFY_TOKEN": "ap-t",
                "SOCIALAPIS_TOKEN": "sa-t",
                "SCRAPECREATORS_API_KEY": "sc-t",
                "SOCIAVAULT_API_KEY": "",
                "RAPIDAPI_KEY": "",
                "SCRAPER_MODE": "failover",
            }
            with (
                mock.patch.dict(os.environ, env_patch, clear=False),
                mock.patch.object(monitor, "SEEN_PATH", seen_path),
                mock.patch.object(monitor, "SEEN_FINGERPRINTS_PATH", fp_path),
                mock.patch.object(monitor, "LAST_RUN_PATH", last_run_path),
                mock.patch.object(monitor, "DATA_FEED_PATH", data_feed),
                mock.patch.object(monitor, "DOCS_FEED_PATH", docs_feed),
                mock.patch.object(monitor, "fetch_brightdata_posts", side_effect=err_402) as mock_bd,
                mock.patch.object(monitor, "fetch_apify_posts", side_effect=err_402) as mock_ap,
                mock.patch.object(monitor, "fetch_socialapis_group_posts", side_effect=fake_sa),
                mock.patch.object(monitor, "fetch_scrapecreators_group_posts", side_effect=fake_sc),
            ):
                rc = monitor.run_monitor(dry_run=False)
                self.assertEqual(rc, 0)
                mock_bd.assert_called_once()
                mock_ap.assert_called_once()
                self.assertEqual(sa_calls["n"], 2)
                self.assertEqual(len(sc_calls), 7)  # 8 enabled groups - 1 handled by socialapis
                feed_out = json.loads(docs_feed.read_text(encoding="utf-8"))
                self.assertEqual(feed_out["totalPosts"], 2)
                ids = {p["id"] for p in feed_out["posts"]}
                self.assertEqual(ids, {"fb-sa-post-1", "fb-sc-post-2"})
                last_run = json.loads(last_run_path.read_text(encoding="utf-8"))
                self.assertEqual(last_run["providers_used"], ["socialapis", "scrapecreators"])
                self.assertEqual(last_run["provider_used"], "socialapis,scrapecreators")
                self.assertTrue(any("402" in e for e in last_run["provider_errors"]))
                self.assertTrue(any("429" in e for e in last_run["provider_errors"]))

    def test_default_public_groups_exported_in_feed(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            seen_path = tmp_path / "seen_ids.json"
            fp_path = tmp_path / "seen_fingerprints.json"
            data_feed = tmp_path / "data_feed.json"
            docs_feed = tmp_path / "docs_feed.json"
            with (
                mock.patch.object(monitor, "SEEN_PATH", seen_path),
                mock.patch.object(monitor, "SEEN_FINGERPRINTS_PATH", fp_path),
                mock.patch.object(monitor, "DATA_FEED_PATH", data_feed),
                mock.patch.object(monitor, "DOCS_FEED_PATH", docs_feed),
            ):
                rc = monitor.run_monitor(dry_run=True)
                self.assertEqual(rc, 0)
                payload = json.loads(docs_feed.read_text(encoding="utf-8"))
                default_public = payload.get("defaultPublicGroups", [])
                self.assertEqual(len(default_public), 8)
                self.assertEqual(CONFIG.get("max_posts_per_group"), 15)
                for item in default_public:
                    self.assertTrue(item.get("name"))
                    self.assertTrue(
                        str(item.get("url", "")).startswith("https://www.facebook.com/groups/")
                    )


if __name__ == "__main__":
    unittest.main()
