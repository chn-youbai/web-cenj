"""Run with python -B tests/studio_worker_test.py. No cloud GPU credentials needed."""

import importlib.util
import os
import threading
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

path = Path(__file__).resolve().parents[1] / "public/studio/agent.py"
spec = importlib.util.spec_from_file_location("studio_agent", path)
agent = importlib.util.module_from_spec(spec)
spec.loader.exec_module(agent)


class AgentTests(unittest.TestCase):
    def test_forge_canvas_load_order(self):
        script_path = b"file=/workspace/forge/modules_forge/forge_canvas/canvas.min.js?123.45"
        page = b"<head></head>" + rb"\u003cscript src=\"" + script_path + rb"\"\u003e\u003c/script\u003e"
        fixed = agent.prepare_forge_html(page)
        self.assertEqual(fixed.count(script_path), 1)
        self.assertIn(script_path, fixed.split(b"</head>")[0])
        self.assertEqual(agent.prepare_forge_html(fixed), fixed)
        self.assertEqual(agent.prepare_forge_html(b"<head></head>"), b"<head></head>")

    def test_relay_fallback_and_recovery(self):
        state = agent.WorkerState()
        conn = agent.NativeConnection(None, state, "tunnel_url")
        with (
            patch.object(agent, "EngineRelay") as factory,
            patch.object(agent, "ensure_aiohttp"),
            patch.object(conn.quick, "sync") as quick,
        ):
            link = factory.return_value
            link.online = False
            link.started = agent.time.monotonic() - 20
            conn.sync(True, "forge", 7860, "auto")
            quick.assert_called_with(True, 7860)
            conn.sync(True, "forge", 7860, "relay")
            quick.assert_called_with(False, 7860)
            link.online = True
            link.key = "a" * 64
            link.host = "cenj-forge.cenjing.workers.dev"
            conn.sync(True, "forge", 7860, "auto")
            self.assertEqual(state.tunnel_url, "https://" + link.host + "/_studio#" + link.key)
            conn.sync(False, "forge", 7860, "auto")
            link.stop.assert_called_once()
            self.assertFalse(state.tunnel_url)

    def test_engine_plan(self):
        cfg = {"split_engines": True}
        self.assertEqual(agent.engine_plan(cfg, 2), [("comfyui", 1), ("forge", 0)])
        self.assertEqual(agent.engine_plan(cfg, 1), [("comfyui", 0)])
        cfg["engine"] = "forge"
        self.assertEqual(agent.engine_plan(cfg, 2), [("forge", 0), ("comfyui", 1)])

    def test_black_image_is_rejected(self):
        from io import BytesIO

        from PIL import Image

        for value in [0, 1]:
            buf = BytesIO()
            Image.new("RGB", (16, 16), (value, 0, 0)).save(buf, "PNG")
            if value:
                agent.check_image(buf.getvalue())
            else:
                with self.assertRaisesRegex(ValueError, "纯黑"):
                    agent.check_image(buf.getvalue())

    def test_native_sync(self):
        import tempfile

        from PIL import Image

        with tempfile.TemporaryDirectory() as tmp, patch.object(agent, "WORK_DIR", Path(tmp)):
            api = MagicMock()
            api.post_sd.return_value = {
                "settings": {"workflows/demo.json": {"nodes": []}, "workflows/../../bad.json": {}}
            }
            backup = agent.NativeBackup(api, "comfyui", 1)
            backup.restore()
            self.assertTrue((backup.root / "workflows/demo.json").exists())
            self.assertFalse((backup.root.parent / "bad.json").exists())
            (backup.root / "comfy.settings.json").write_text('{"api_key":"private","theme":"dark"}')
            (backup.images / "_studio_queue").mkdir(parents=True)
            for name in ("a.png", "_studio_queue/a.png"):
                Image.new("RGB", (8, 8), "white").save(backup.images / name)
            backup.sync(final=True)
            backup.sync(final=True)
            calls = [c.args[0] for c in api.post_sd.call_args_list]
            self.assertEqual([c["operation"] for c in calls], ["load", "save", "image"])
            self.assertEqual(calls[1]["settings"]["comfy.settings.json"], {"theme": "dark"})
            self.assertTrue(calls[2]["name"].endswith(".png"))

    def test_detection_and_device_isolation(self):
        with patch.object(agent.subprocess, "check_output", return_value="0\n1\n"):
            self.assertEqual(agent.gpu_count({}), 2)
            self.assertEqual(agent.gpu_count({"max_gpus": 1}), 1)
        with patch.object(agent.subprocess, "check_output", side_effect=OSError()):
            self.assertEqual(agent.gpu_count({}), 1)
        with patch.dict(os.environ, WEB_CENJ_WORKER_TOKEN="test"):
            for slot in (0, 1):
                env = agent.engine_env(slot)
                self.assertEqual(env["CUDA_VISIBLE_DEVICES"], str(slot))
                self.assertNotIn("WEB_CENJ_WORKER_TOKEN", env)

    def test_scheduler_runs_two_jobs_in_parallel(self):
        import tempfile

        jobs = {0: "left", 1: "right"}
        results = []
        barrier = threading.Barrier(2, timeout=4)

        def request(client, body, **kwargs):
            if body["action"] == "worker_heartbeat":
                return {"status": "ok", "config": {"idle_action": "stop_agent"}}
            slot = body["slot"]
            if slot not in jobs:
                return {"stop_requested": True}
            name = jobs.pop(slot)
            return {"job": {"id": name, "lease": "lease-" + name}}

        def execute(job, model, client):
            barrier.wait()
            return (b"image", "image/png", 512, 512, 12)

        def upload(client, name, *args):
            results.append((client.slot, name, client.lease))

        proc = MagicMock()
        proc.poll.return_value = None
        proc.attached = False
        with (
            tempfile.TemporaryDirectory() as tmp,
            patch.object(agent, "WORK_DIR", Path(tmp)),
            patch.object(agent, "resolve_worker_token", return_value="test"),
            patch.object(agent, "gpu_count", return_value=2),
            patch.object(agent, "detect_running_engine", return_value=None),
            patch.object(agent, "discover_local_models", return_value={"checkpoints": [], "loras": [], "controlnet": []}),
            patch.object(agent, "query_gpu_info", return_value=("RTX 4090 x2", 0, 48000)),
            patch.object(agent, "ensure_checkpoint", return_value=Path("model.safetensors")),
            patch.object(agent, "start_comfyui", return_value=proc),
            patch.object(agent, "execute_comfy_job", execute),
            patch.object(agent, "check_image"),
            patch.object(agent.ApiClient, "post_sd", request),
            patch.object(agent.ApiClient, "upload_image", upload),
            patch.object(agent.signal, "signal"),
        ):
            agent.main()
        self.assertEqual(sorted(results), [(0, "left", "lease-left"), (1, "right", "lease-right")])

    def test_cancel_does_not_interrupt_other_gpu(self):
        client = agent.ApiClient("https://example.org", "test")
        client.slot = 1
        with (
            patch.object(agent, "execute_comfy_job", side_effect=agent.Cancelled()),
            patch.object(agent, "interrupt") as interrupt,
            patch.object(client, "upload_image") as upload,
        ):
            agent.render("comfyui", Path("model"), client, {"id": "b"})
            interrupt.assert_called_once_with("comfyui", 1)
            upload.assert_not_called()

    def test_ensure_forge_python_uses_py310_venv_on_py313(self):
        import tempfile

        state = agent.WorkerState()
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            calls = []

            def fake_run(cmd, **kwargs):
                calls.append(cmd)
                if "venv" in cmd:
                    py_bin = tmp_path / "forge-venv" / "bin" / "python"
                    py_bin.parent.mkdir(parents=True, exist_ok=True)
                    py_bin.write_text("", encoding="utf-8")

            with (
                patch.object(agent, "WORK_DIR", tmp_path),
                patch.object(agent.sys, "version_info", (3, 13, 16)),
                patch.object(agent, "run_cmd", side_effect=fake_run),
            ):
                py_path = agent.ensure_forge_python(state)
                self.assertEqual(py_path, str(tmp_path / "forge-venv" / "bin" / "python"))
                self.assertTrue((tmp_path / "forge-venv" / ".forge_py310_ready").exists())
                self.assertTrue(any("3.10" in c for c in calls))
                self.assertTrue(any("joblib" in c for c in calls))
                calls.clear()
                self.assertEqual(agent.ensure_forge_python(state), py_path)
                self.assertEqual(calls, [])

    def test_decode_data_url(self):
        raw, mime, ext = agent._decode_data_url("data:image/jpeg;base64,aGVsbG8=")
        self.assertEqual(raw, b"hello")
        self.assertEqual(mime, "image/jpeg")
        self.assertEqual(ext, "jpg")
        with self.assertRaises(RuntimeError):
            agent._decode_data_url("data:text/html;base64,aGVsbG8=")

    def test_resolve_work_dir_prefers_env(self):
        with patch.dict(os.environ, {"WEB_CENJ_WORK_DIR": "/tmp/custom-studio-dir"}):
            self.assertEqual(agent.resolve_work_dir(), Path("/tmp/custom-studio-dir"))

    def test_should_handle_idle_modes(self):
        self.assertEqual(agent.should_handle_idle("stop_agent", 10, 60), "none")
        self.assertEqual(agent.should_handle_idle("keep", 120, 60), "none")
        self.assertEqual(agent.should_handle_idle("close_tunnel", 120, 60), "close_tunnel")
        self.assertEqual(agent.should_handle_idle("stop_agent", 120, 60), "stop")

    def test_detect_running_engine_and_attach_lifecycle(self):
        fake_resp = MagicMock()
        fake_resp.status = 200
        fake_resp.__enter__.return_value = fake_resp

        def fake_urlopen(url, timeout=1.5):
            if "9000/system_stats" in url:
                return fake_resp
            raise OSError("refused")

        with patch.dict(os.environ, {}, clear=False), patch.object(agent.urllib.request, "urlopen", side_effect=fake_urlopen):
            self.assertEqual(agent.detect_running_engine("comfyui", 0), 9000)

        proc = agent.AttachedProcess("comfyui", 9000)
        self.assertTrue(proc.attached)
        self.assertIsNone(proc.poll())
        proc.terminate()
        proc.kill()
        self.assertEqual(proc.wait(timeout=1), 0)


class TunnelTests(unittest.IsolatedAsyncioTestCase):
    async def test_gateway_requires_auth_and_forwards_websocket(self):
        from aiohttp import web
        from aiohttp.test_utils import TestClient, TestServer

        async def echo(request):
            ws = web.WebSocketResponse()
            await ws.prepare(request)
            await ws.send_str(await ws.receive_str())
            return ws

        app = web.Application()
        app.router.add_get("/ws", echo)
        async with (
            TestServer(app) as engine,
            TestClient(TestServer(agent.build_gateway(engine.port, "test"))) as client,
        ):
            self.assertEqual((await client.get("/ws")).status, 403)
            self.assertEqual((await client.post("/_studio", data=b"wrong")).status, 403)
            result = await client.post("/_studio", data=b"test")
            self.assertEqual(result.status, 204)
            self.assertIn("SameSite=Strict", result.headers["Set-Cookie"])
            embedded = await client.post("/_studio", data=b"test", headers={"X-Studio-Embed": "1"})
            self.assertIn("SameSite=None; Partitioned", embedded.headers["Set-Cookie"])
            self.assertEqual(
                (await client.get("/_studio/check", headers={"Cookie": "studio_gate=test"})).status, 204
            )
            self.assertEqual(
                (
                    await client.get(
                        "/ws", headers={"Cookie": "studio_gate=test", "Origin": "https://evil.invalid"}
                    )
                ).status,
                403,
            )
            async with client.ws_connect("/ws", headers={"Cookie": "studio_gate=test"}) as ws:
                await ws.send_str("test")
                self.assertEqual(await ws.receive_str(), "test")


if __name__ == "__main__":
    unittest.main()
