"""Run with python -B tests/studio_worker_test.py. No Kaggle credentials needed."""

import importlib.util
import os
import threading
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

path = Path(__file__).resolve().parents[1] / "public/kaggle/worker.py"
spec = importlib.util.spec_from_file_location("studio_worker", path)
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)


class WorkerTests(unittest.TestCase):
    def test_engine_plan(self):
        cfg = {"split_engines": True}
        self.assertEqual(worker.engine_plan(cfg, 2), [("comfyui", 1), ("forge", 0)])
        self.assertEqual(worker.engine_plan(cfg, 1), [("comfyui", 0)])
        cfg["engine"] = "forge"
        self.assertEqual(worker.engine_plan(cfg, 2), [("forge", 0), ("comfyui", 1)])

    def test_black_image_is_rejected(self):
        from io import BytesIO

        from PIL import Image

        for value in [0, 1]:
            buf = BytesIO()
            Image.new("RGB", (16, 16), (value, 0, 0)).save(buf, "PNG")
            if value:
                worker.check_image(buf.getvalue())
            else:
                with self.assertRaisesRegex(ValueError, "纯黑"):
                    worker.check_image(buf.getvalue())

    def test_native_sync(self):
        import tempfile

        from PIL import Image

        with tempfile.TemporaryDirectory() as tmp, patch.object(worker, "WORK_DIR", Path(tmp)):
            api = MagicMock()
            api.post_sd.return_value = {
                "settings": {"workflows/demo.json": {"nodes": []}, "workflows/../../bad.json": {}}
            }
            backup = worker.NativeBackup(api, "comfyui", 1)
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
        with patch.object(worker.subprocess, "check_output", return_value="0\n1\n"):
            self.assertEqual(worker.gpu_count({}), 2)
            self.assertEqual(worker.gpu_count({"max_gpus": 1}), 1)
        with patch.object(worker.subprocess, "check_output", side_effect=OSError()):
            self.assertEqual(worker.gpu_count({}), 1)
        with patch.dict(os.environ, WEB_CENJ_WORKER_TOKEN="test"):
            for slot in (0, 1):
                env = worker.engine_env(slot)
                self.assertEqual(env["CUDA_VISIBLE_DEVICES"], str(slot))
                self.assertNotIn("WEB_CENJ_WORKER_TOKEN", env)

    def test_scheduler_runs_two_jobs_in_parallel(self):
        import tempfile

        jobs = {0: "left", 1: "right"}
        results = []
        barrier = threading.Barrier(2, timeout=4)

        def request(client, body, **kwargs):
            if body["action"] == "worker_heartbeat":
                return {"status": "ok", "config": {}}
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
        with (
            tempfile.TemporaryDirectory() as tmp,
            patch.object(worker, "WORK_DIR", Path(tmp)),
            patch.object(worker, "resolve_worker_token", return_value="test"),
            patch.object(worker, "gpu_count", return_value=2),
            patch.object(worker, "query_gpu_info", return_value=("T4 x2", 0, 30000)),
            patch.object(worker, "ensure_checkpoint", return_value=Path("model.safetensors")),
            patch.object(worker, "start_comfyui", return_value=proc),
            patch.object(worker, "execute_comfy_job", execute),
            patch.object(worker, "check_image"),
            patch.object(worker.ApiClient, "post_sd", request),
            patch.object(worker.ApiClient, "upload_image", upload),
            patch.object(worker.signal, "signal"),
        ):
            worker.main()
        self.assertEqual(sorted(results), [(0, "left", "lease-left"), (1, "right", "lease-right")])

    def test_cancel_does_not_interrupt_other_gpu(self):
        client = worker.ApiClient("https://example.org", "test")
        client.slot = 1
        with (
            patch.object(worker, "execute_comfy_job", side_effect=worker.Cancelled()),
            patch.object(worker, "interrupt") as interrupt,
            patch.object(client, "upload_image") as upload,
        ):
            worker.render("comfyui", Path("model"), client, {"id": "b"})
            interrupt.assert_called_once_with("comfyui", 1)
            upload.assert_not_called()

    def test_ensure_forge_python_uses_py310_venv_on_py313(self):
        import tempfile

        state = worker.WorkerState()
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
                patch.object(worker, "WORK_DIR", tmp_path),
                patch.object(worker.sys, "version_info", (3, 13, 16)),
                patch.object(worker, "run_cmd", side_effect=fake_run),
            ):
                py_path = worker.ensure_forge_python(state)
                self.assertEqual(py_path, str(tmp_path / "forge-venv" / "bin" / "python"))
                self.assertTrue((tmp_path / "forge-venv" / ".forge_py310_ready").exists())
                self.assertTrue(any("3.10" in c for c in calls))
                self.assertTrue(any("joblib" in c for c in calls))
                # Second call reuses existing venv without running commands
                calls.clear()
                self.assertEqual(worker.ensure_forge_python(state), py_path)
                self.assertEqual(calls, [])

    def test_decode_data_url(self):
        raw, mime, ext = worker._decode_data_url("data:image/jpeg;base64,aGVsbG8=")
        self.assertEqual(raw, b"hello")
        self.assertEqual(mime, "image/jpeg")
        self.assertEqual(ext, "jpg")
        with self.assertRaises(RuntimeError):
            worker._decode_data_url("data:text/html;base64,aGVsbG8=")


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
            TestClient(TestServer(worker.build_gateway(engine.port, "test"))) as client,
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
