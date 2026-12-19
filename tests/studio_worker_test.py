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
    def test_forge_reports_subprocess_error(self):
        import sys
        import tempfile

        with tempfile.TemporaryDirectory() as tmp, patch.object(worker, "FORGE_DIR", Path(tmp)):
            Path(tmp, "launch.py").write_text(
                "raise ModuleNotFoundError('missing dependency')", encoding="utf-8"
            )
            with self.assertRaisesRegex(RuntimeError, "GPU 1 .*ModuleNotFoundError: missing dependency"):
                worker.launch_forge(sys.executable, worker.engine_env(0), 0)
        self.assertNotIn("sensitive", worker.startup_detail("ERROR: token=sensitive"))
        self.assertNotIn("sensitive", worker.startup_detail("ERROR: https://example.org/sensitive"))

    def test_forge_bootstrap_once(self):
        import sys
        import tempfile

        with (
            tempfile.TemporaryDirectory() as tmp,
            patch.object(worker, "WORK_DIR", Path(tmp)),
            patch.object(worker, "FORGE_DIR", Path(tmp)),
            patch.object(worker, "launch_forge") as launch,
            patch.object(worker, "forge_python", return_value=sys.executable),
        ):
            Path(tmp, "launch.py").touch()
            for slot in (0, 1):
                worker.start_forge(Path(tmp, "model.safetensors"), [], [], worker.WorkerState(), slot)
                env = launch.call_args.args[1]
                self.assertNotIn("TORCH_COMMAND", env)
                self.assertEqual("--skip-prepare-environment" in env["COMMANDLINE_ARGS"], bool(slot))
                self.assertIn(f"--port {7860 + slot}", env["COMMANDLINE_ARGS"])

    def test_forge_python_isolation(self):
        import tempfile

        with (
            tempfile.TemporaryDirectory() as tmp,
            patch.object(worker, "WORK_DIR", Path(tmp)),
            patch.object(worker.sys, "version_info", (3, 12)),
            patch.object(worker, "run_cmd") as run,
            patch("shutil.which", return_value="/bin/uv"),
        ):
            env = {"PYTHONPATH": "host"}
            python = worker.forge_python(env, 0)
            self.assertEqual(worker.forge_python(env, 1), python)
            self.assertEqual(run.call_count, 2)
            self.assertIn("3.11", run.call_args_list[0].args[0])
            self.assertNotIn("PYTHONPATH", env)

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
            async with client.ws_connect("/ws", headers={"Cookie": "studio_gate=test"}) as ws:
                await ws.send_str("test")
                self.assertEqual(await ws.receive_str(), "test")


if __name__ == "__main__":
    unittest.main()
