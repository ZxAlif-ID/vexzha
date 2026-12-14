import sys
import tempfile
import unittest
from pathlib import Path

COMPANION_DIR = Path(__file__).resolve().parent.parent / "companion"
sys.path.insert(0, str(COMPANION_DIR))

import engine  # noqa: E402


class TestCompanionEngine(unittest.TestCase):
    def test_sanitize_filename_blocks_traversal_and_reserved(self) -> None:
        self.assertEqual(engine.sanitize_filename("../../../etc/passwd"), "etc_passwd")
        self.assertEqual(engine.sanitize_filename("CON", "fallback"), "fallback")
        self.assertEqual(engine.sanitize_filename("Video: Title? *2026*"), "Video_ Title_ _2026")

    def test_classify_url_detects_gallery_and_adult_domains(self) -> None:
        g = engine.classify_url("https://www.pixiv.net/artworks/123")
        self.assertEqual(g["preferred_engine"], "gallery-dl")
        self.assertFalse(g["is_adult"])

        a = engine.classify_url("https://www.pornhub.com/view_video.php?viewkey=1")
        self.assertTrue(a["is_adult"])

    def test_netscape_cookies_and_waguri_payload(self) -> None:
        raw = "# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t0\tSOCS\tCAI\n"
        parsed = engine.parse_netscape_cookies(raw)
        self.assertEqual(parsed["youtube.com"], "SOCS=CAI")
        payload = engine.build_waguri_payload("https://example.com", force_refresh=True)
        self.assertEqual(payload["mode"], "auto")
        self.assertTrue(payload["capture_content"])
        self.assertTrue(payload["force_refresh"])

    def test_history_store_crud_and_adult_filtering(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            db = engine.HistoryStore(Path(tmp) / "test.db")
            db.upsert_task({"task_id": "t1", "url": "https://a.com", "title": "SFW", "status": "done", "is_adult": False, "created_at": 1.0})
            db.upsert_task({"task_id": "t2", "url": "https://b.com", "title": "NSFW", "status": "done", "is_adult": True, "created_at": 2.0})
            sfw_only = db.list_history(include_adult=False)
            self.assertEqual(len(sfw_only), 1)
            self.assertEqual(sfw_only[0]["task_id"], "t1")
            all_rows = db.list_history(include_adult=True)
            self.assertEqual(len(all_rows), 2)


if __name__ == "__main__":
    unittest.main()
