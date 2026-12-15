import asyncio
import atexit
import io
import json
import os
import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

_TEST_DATA_DIR = tempfile.mkdtemp(prefix="vexzha_hub_test_")
os.environ["VEXZHA_DATA_DIR"] = _TEST_DATA_DIR
atexit.register(lambda: shutil.rmtree(_TEST_DATA_DIR, ignore_errors=True))

COMPANION_DIR = Path(__file__).resolve().parent.parent / "companion"
if str(COMPANION_DIR) not in sys.path:
    sys.path.insert(0, str(COMPANION_DIR))

import server  # noqa: E402
import vexzha_hub as hub  # noqa: E402


async def _asgi_request(app, method: str, path: str, query_string: str = "", headers: dict[str, str] | None = None):
    raw_headers = [(k.lower().encode("latin-1"), v.encode("latin-1")) for k, v in (headers or {}).items()]
    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": method.upper(),
        "scheme": "http",
        "path": path,
        "raw_path": path.encode("latin-1"),
        "query_string": query_string.encode("latin-1"),
        "headers": raw_headers,
        "client": ("127.0.0.1", 50000),
        "server": ("127.0.0.1", 9090),
    }
    sent = False
    done = asyncio.Event()

    async def receive():
        nonlocal sent
        if not sent:
            sent = True
            return {"type": "http.request", "body": b"", "more_body": False}
        await done.wait()
        return {"type": "http.disconnect"}

    status_code = 500
    resp_headers: list[tuple[str, str]] = []
    chunks: list[bytes] = []

    async def send(message):
        nonlocal status_code, resp_headers
        if message["type"] == "http.response.start":
            status_code = message["status"]
            resp_headers = [(k.decode("latin-1").lower(), v.decode("latin-1")) for k, v in message.get("headers", [])]
        elif message["type"] == "http.response.body":
            chunks.append(message.get("body", b""))
            if not message.get("more_body", False):
                done.set()

    await app(scope, receive, send)
    done.set()
    return status_code, resp_headers, b"".join(chunks)


class TestVexzhaHub(unittest.TestCase):
    def test_parse_excluded_port_ranges(self) -> None:
        sample = """
Protocol tcp Port Exclusion Ranges

Start Port    End Port
----------    --------
      5357        5357
     50000       50059     *
     55000       55100
"""
        ranges = hub.parse_excluded_port_ranges(sample)
        self.assertEqual(ranges, [(5357, 5357), (50000, 50059), (55000, 55100)])

    def test_classify_interfaces_filters_virtual_adapters(self) -> None:
        sample = """
Windows IP Configuration

Ethernet adapter vEthernet (WSL (Hyper-V firewall)):
   IPv4 Address. . . . . . . . . . . : 172.24.16.1(Preferred)

Wireless LAN adapter Wi-Fi:
   IPv4 Address. . . . . . . . . . . : 192.168.1.42(Preferred)

Ethernet adapter Remote NDIS based Internet Sharing Device:
   IPv4 Address. . . . . . . . . . . : 192.168.42.129(Preferred)

Ethernet adapter Ethernet 2:
   IPv4 Address. . . . . . . . . . . : 169.254.12.34(Preferred)

Unknown adapter WireGuard Tunnel:
   IPv4 Address. . . . . . . . . . . : 10.7.0.2(Preferred)

Ethernet adapter Disconnected NIC:
   Media State . . . . . . . . . . . : Media disconnected
   IPv4 Address. . . . . . . . . . . : 192.168.88.5
"""
        all_nics = hub.classify_interfaces_from_ipconfig(sample)
        physical = [n for n in all_nics if not n["virtual"]]
        ips = [n["ip"] for n in physical]
        self.assertEqual(ips, ["192.168.1.42", "192.168.42.129", "169.254.12.34"])
        kinds = {n["ip"]: n["kind"] for n in physical}
        self.assertEqual(kinds["192.168.1.42"], "wifi")
        self.assertEqual(kinds["192.168.42.129"], "usb_tether")
        self.assertEqual(kinds["169.254.12.34"], "direct_cable")

    def test_terminate_pid_hard_blocks_system_pids(self) -> None:
        with self.assertRaises(ValueError):
            hub.terminate_pid_graceful(4)
        with self.assertRaises(ValueError):
            hub.terminate_pid_graceful(0)

    def test_rotate_log_if_needed(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            log_path = Path(tmp) / "companion.log"
            log_path.write_text("x" * 2048, encoding="utf-8")
            rotated = hub.rotate_log_if_needed(log_path, max_bytes=1024, keep=2)
            self.assertTrue(rotated)
            self.assertFalse(log_path.exists())
            self.assertTrue((Path(tmp) / "companion.log.1").is_file())

    def test_rich_escape_handles_brackets_and_backslashes(self) -> None:
        ui = hub.NebulaUI(no_anim=True)
        tricky = r"C:\ProgramData\demo[1]\file [WinError 5] Access denied"
        escaped = hub.rich_escape(tricky)
        if hub.HAS_RICH and ui.console is not None:
            buf = io.StringIO()
            ui.console = hub.Console(file=buf, force_terminal=False, color_system=None)
            ui.err(tricky)
            self.assertIn("WinError 5", buf.getvalue())
        self.assertIn("WinError 5", escaped)

    def test_render_terminal_qr_half_blocks_and_plain(self) -> None:
        lan_qr = hub.render_terminal_qr("http://192.168.1.42:9090/", plain=False, border=2)
        self.assertGreater(len(lan_qr), 10)
        self.assertTrue(all(len(line) == len(lan_qr[0]) for line in lan_qr))

        remote_qr = hub.render_terminal_qr("https://vexzha-demo-test.trycloudflare.com/?pin=123456", plain=True, border=2)
        self.assertGreater(len(remote_qr), 25)
        self.assertIn("##", "\n".join(remote_qr))

    def test_server_static_routes_traversal_and_access_pin(self) -> None:
        prev_pin = server.ACCESS_PIN
        try:
            server.ACCESS_PIN = ""
            status, _h, body = asyncio.run(_asgi_request(server.app, "GET", "/"))
            self.assertEqual(status, 200)
            self.assertIn(b"Vexzha", body)

            status_l, _h, body_l = asyncio.run(_asgi_request(server.app, "GET", "/share.html"))
            self.assertEqual(status_l, 200)
            self.assertIn(b"Vexzha", body_l)

            recovered = server._recover_media_from_waguri_html(
                '<title>Bypass Clip</title><video src="https://cdn.example.com/ok.mp4"></video>',
                "https://example.com/watch"
            )
            self.assertIsNotNone(recovered)
            self.assertTrue(recovered["ok"])
            self.assertEqual(recovered["formats"][0]["url"], "https://cdn.example.com/ok.mp4")

            status_t, _h, _b = asyncio.run(_asgi_request(server.app, "GET", "/../package.json"))
            self.assertEqual(status_t, 404)

            server.ACCESS_PIN = "246810"
            status_h, _h, body_h = asyncio.run(_asgi_request(server.app, "GET", "/health"))
            self.assertEqual(status_h, 200)
            self.assertTrue(json.loads(body_h.decode("utf-8"))["pin_required"])

            status_401, _h, body_401 = asyncio.run(_asgi_request(server.app, "GET", "/api/history"))
            self.assertEqual(status_401, 401)
            self.assertEqual(json.loads(body_401.decode("utf-8"))["code"], "PIN_REQUIRED")

            status_ok, _h, _b = asyncio.run(
                _asgi_request(server.app, "GET", "/api/history", headers={"X-Vexzha-Pin": "246810"})
            )
            self.assertEqual(status_ok, 200)

            status_q, headers_q, _b = asyncio.run(
                _asgi_request(server.app, "GET", "/", query_string="pin=246810")
            )
            self.assertEqual(status_q, 200)
            set_cookies = [v for k, v in headers_q if k == "set-cookie"]
            self.assertTrue(any("vexzha_pin=246810" in c for c in set_cookies))
        finally:
            server.ACCESS_PIN = prev_pin

    def test_encode_qr_png_valid_structure(self) -> None:
        png = hub.encode_qr_png("https://vexzha-demo.trycloudflare.com/?pin=123456", scale=4, border=2)
        self.assertTrue(png.startswith(b"\x89PNG\r\n\x1a\n"))
        self.assertIn(b"IHDR", png)
        self.assertIn(b"IDAT", png)
        self.assertIn(b"IEND", png)

    def test_telegram_push_dry_run_https_inline_guard(self) -> None:
        lan = hub.push_to_telegram("Vexzha LAN", "http://192.168.1.42:9090/?pin=123456", ["Mode: LAN"], dry_run=True)
        self.assertTrue(lan["ok"])
        self.assertEqual(lan["endpoint"], "sendPhoto")
        self.assertFalse(lan["has_inline_button"])
        self.assertGreater(lan["png_bytes"], 100)

        remote = hub.push_to_telegram("Vexzha Remote", "https://vexzha-demo.trycloudflare.com/?pin=123456", dry_run=True)
        self.assertTrue(remote["ok"])
        self.assertEqual(remote["endpoint"], "sendPhoto")
        self.assertTrue(remote["has_inline_button"])

    def test_telegram_fallback_and_mocked_send_photo(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            agysn_cfg = Path(tmp) / "agysn-telegram.json"
            agysn_cfg.write_text(json.dumps({"bot_token": "000000:TESTTOKEN", "chat_id": "999888"}), encoding="utf-8")
            prev_tg = hub.TELEGRAM_FILE
            try:
                hub.TELEGRAM_FILE = Path(tmp) / "missing.json"
                resolved = hub.load_telegram_config(fallback_paths=[agysn_cfg])
                self.assertTrue(resolved["configured"])
                self.assertEqual(resolved["source"], "agysn-telegram.json")
            finally:
                hub.TELEGRAM_FILE = prev_tg

        class FakeResp:
            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

            def read(self):
                return json.dumps({"ok": True, "result": {"message_id": 42}}).encode("utf-8")

        captured = {}

        def fake_urlopen(req, timeout=12):
            captured["url"] = req.full_url
            captured["ctype"] = req.get_header("Content-type")
            captured["body"] = req.data
            return FakeResp()

        with patch("vexzha_hub.urllib.request.urlopen", side_effect=fake_urlopen):
            res = hub.push_to_telegram(
                "Vexzha Cloudflare",
                "https://vexzha-demo.trycloudflare.com/?pin=123456",
                ["Access PIN: 123456"],
                cfg_override={"bot_token": "000000:TESTTOKEN", "chat_id": "999888", "configured": True, "source": "test"},
            )
        self.assertTrue(res["ok"])
        self.assertEqual(res["endpoint"], "sendPhoto")
        self.assertIn("/sendPhoto", captured["url"])
        self.assertIn("multipart/form-data", captured["ctype"])
        self.assertIn(b"\x89PNG\r\n\x1a\n", captured["body"])


if __name__ == "__main__":
    unittest.main()
