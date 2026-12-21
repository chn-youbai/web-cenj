"""Run with python -B tests/studio_worker_test.py. No cloud GPU credentials needed."""

import importlib.util
import io
import json
import tempfile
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

    def test_detect_running_engine_nexgpu_internal_port_and_html_rejection(self):
        def make_bytes_resp(body: bytes, status: int = 200):
            resp = MagicMock()
            resp.status = status
            resp.read.return_value = body
            resp.__enter__.return_value = resp
            return resp

        def fake_urlopen(url, timeout=1.5):
            if ":8188/" in url:
                # Simulate Caddy/Portal HTML or 401 on 8188
                return make_bytes_resp(b"<html>Login Required</html>", 200)
            if ":18188/system_stats" in url:
                return make_bytes_resp(b'{"system":{"os":"posix"},"devices":[{"name":"RTX A4000"}]}', 200)
            raise OSError("refused")

        with patch.object(agent.urllib.request, "urlopen", side_effect=fake_urlopen):
            self.assertEqual(agent.detect_running_engine("comfyui", 0), 18188)

    def test_download_with_progress_resumes_after_broken_pipe_and_mirror_fallback(self):
        import socket

        payload = b"A" * 1500 + b"B" * 2500
        seen_requests = []

        class StreamStub:
            def __init__(self, status: int, headers: dict[str, str], chunks: list[bytes | Exception]):
                self.status = status
                self.headers = headers
                self._chunks = list(chunks)

            def getcode(self):
                return self.status

            def read(self, _size=-1):
                if not self._chunks:
                    return b""
                item = self._chunks.pop(0)
                if isinstance(item, Exception):
                    raise item
                return item

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

        def fake_urlopen(req, timeout=60):
            url = req.full_url
            rng = req.headers.get("Range")
            seen_requests.append((url, rng))
            if len(seen_requests) == 1:
                # First attempt: delivers 1500 bytes then raises BrokenPipeError mid-SSL read
                return StreamStub(
                    200,
                    {"Content-Length": str(len(payload))},
                    [payload[:1500], BrokenPipeError(32, "Broken pipe")],
                )
            if len(seen_requests) == 2:
                # Second attempt on primary: immediate connection reset (0 progress -> switches to hf-mirror)
                raise ConnectionResetError("reset before progress")
            # Third attempt on hf-mirror with Range: bytes=1500-
            self.assertIn("hf-mirror.com", url)
            self.assertEqual(rng, "bytes=1500-")
            return StreamStub(
                206,
                {
                    "Content-Length": str(len(payload) - 1500),
                    "Content-Range": f"bytes 1500-{len(payload) - 1}/{len(payload)}",
                },
                [payload[1500:], b""],
            )

        state = agent.WorkerState()
        with tempfile.TemporaryDirectory() as tmp:
            dest = Path(tmp) / "sd_xl_turbo_1.0_fp16.safetensors"
            with (
                patch.dict(os.environ, {}, clear=False),
                patch.object(agent.urllib.request, "urlopen", side_effect=fake_urlopen),
            ):
                os.environ.pop("HF_ENDPOINT", None)
                agent.download_with_progress(
                    "https://huggingface.co/stabilityai/sdxl-turbo/resolve/main/sd_xl_turbo_1.0_fp16.safetensors",
                    dest,
                    state,
                    "sd_xl_turbo_1.0_fp16.safetensors",
                    max_attempts=5,
                    retry_delay_base=0.0,
                )
            self.assertTrue(dest.exists())
            self.assertEqual(dest.read_bytes(), payload)
            self.assertFalse(dest.with_suffix(".safetensors.part").exists())

        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as occupied:
            occupied.bind(("127.0.0.1", 0))
            occupied.listen(1)
            busy_port = occupied.getsockname()[1]
            chosen = agent.pick_free_local_port(busy_port)
            self.assertNotEqual(chosen, busy_port)

    def drive_fixture(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        drive = agent.GDriveClient(agent.ApiClient("https://example.invalid", "mock"))
        drive.files["checkpoints:all"] = [{"id": "a", "size": 6, "modifiedTime": "v1"}]
        state = agent.WorkerState()
        state.set(status="ready", status_message="idle")
        dest = Path(tmp.name) / "model.safetensors"

        def download():
            drive.download_file("a", dest, state, "model", "checkpoints", True)

        return state, dest, download

    @staticmethod
    def drive_response(data, content_range=None):
        response = io.BytesIO(data)
        response.status = 206 if content_range else 200
        response.headers = {"Content-Range": content_range} if content_range else {}
        return response

    def test_drive_resumes_without_length_and_reports_progress(self):
        state, dest, download = self.drive_fixture()
        progress = []

        def observe(message):
            state.set(status_message="idle")
            if "MiB/s" in message:
                progress.append(state.snapshot()["status_message"])

        with (
            patch.object(agent, "log", side_effect=observe),
            patch.object(agent.time, "sleep"),
            patch.object(agent.urllib.request, "urlopen", side_effect=[
                self.drive_response(b"abc"), self.drive_response(b"def", "bytes 3-5/6")
            ]) as requests,
        ):
            download()
        self.assertEqual([json.loads(c.args[0].data)["offset"] for c in requests.call_args_list], [0, 3])
        self.assertEqual(dest.read_bytes(), b"abcdef")
        self.assertIn("50.0%", progress[0])
        self.assertEqual(state.snapshot()["status_message"], "idle")
        self.assertFalse(list(dest.parent.glob("*.part")))

    def test_drive_restart_preserves_partial_and_rejects_wrong_range(self):
        state, dest, download = self.drive_fixture()
        with (
            patch.object(agent.time, "sleep"),
            patch.object(agent.urllib.request, "urlopen", side_effect=[
                self.drive_response(b"abc"), self.drive_response(b"wrong", "bytes 1-5/6"),
                self.drive_response(b"abcdef")
            ]) as requests,
        ):
            with self.assertRaisesRegex(RuntimeError, "范围"):
                download()
            self.assertFalse(dest.exists())
            self.assertEqual(state.snapshot()["status_message"], "idle")
            download()
        self.assertEqual(json.loads(requests.call_args.args[0].data)["offset"], 3)
        self.assertEqual(dest.read_bytes(), b"abcdef")

    def test_drive_rejects_error_page_and_low_space(self):
        _, dest, download = self.drive_fixture()
        error_page = self.drive_response(b"<html>")
        error_page.headers["Content-Type"] = "text/html"
        with (
            patch.object(agent.urllib.request, "urlopen", side_effect=[error_page, self.drive_response(b"abcdef")]),
            patch.object(agent.shutil, "disk_usage", return_value=MagicMock(free=1)),
        ):
            with self.assertRaisesRegex(RuntimeError, "text/html"):
                download()
            with self.assertRaisesRegex(RuntimeError, "空间不足"):
                download()
        self.assertFalse(dest.exists())

    def test_drive_distinguishes_existing_models_empty_folder_and_failure(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            engine = root / "Stable-diffusion"
            engine.mkdir()
            cache = root / "cache"
            cache.mkdir()
            (engine / "local.ckpt").write_bytes(b"local")
            (cache / "cached.ckpt").write_bytes(b"cached")
            (engine / "cached.ckpt").symlink_to(cache / "cached.ckpt")
            drive = MagicMock()
            state = agent.WorkerState()
            with (
                patch.object(agent, "MODELS_DIR", cache),
                patch.object(agent, "detect_engine_models_root", return_value=root),
                patch.object(agent, "log") as log,
            ):
                for items, expected in [
                    ([{"id": "1", "name": "local.ckpt"}, {"id": "2", "name": "cached.ckpt"}], "已有 2 个"),
                    ([], "未找到可同步"),
                    (OSError("offline"), "1 项失败"),
                ]:
                    drive.list_files.side_effect = [items, [], [], []]
                    self.assertEqual(agent.sync_gdrive_models_to_engine(
                        drive, "forge", 17860, state, threading.Event()
                    ), 0)
                    self.assertIn(expected, log.call_args.args[0])
            drive.download_file.assert_not_called()
            self.assertEqual((engine / "local.ckpt").read_bytes(), b"local")

    def test_sync_gdrive_models_to_attached_forge_engine(self):

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            forge_models = root / "forge_models"
            (forge_models / "Stable-diffusion").mkdir(parents=True)
            cache_root = root / "cache"

            gdrive = MagicMock()
            gdrive.refresh.return_value = True

            def fake_list(folder, include_all=False):
                self.assertTrue(include_all)
                if folder == "checkpoints":
                    return [{"id": "f1", "name": "civitai_xl.safetensors"}]
                if folder == "loras":
                    self.assertTrue(any("refresh-checkpoints" in u for u in refreshed))
                    return [{"id": "f2", "name": "detail.safetensors"}]
                return []

            def fake_download(fid, dest, state, label, folder_name="", include_all=False):
                dest.parent.mkdir(parents=True, exist_ok=True)
                dest.write_bytes(b"weights-" + fid.encode())

            gdrive.list_files.side_effect = fake_list
            gdrive.download_file.side_effect = fake_download

            refreshed = []

            class DummyResp:
                def __enter__(self):
                    return self

                def __exit__(self, *args):
                    return False

            def fake_urlopen(req, timeout=10):
                url = req.full_url if hasattr(req, "full_url") else str(req)
                refreshed.append(url)
                return DummyResp()

            state = agent.WorkerState()
            stop_ev = threading.Event()
            with (
                patch.object(agent, "MODELS_DIR", cache_root / "checkpoints"),
                patch.object(agent, "LORAS_DIR", cache_root / "loras"),
                patch.object(agent, "VAE_DIR", cache_root / "vae"),
                patch.object(agent, "CONTROLNET_DIR", cache_root / "controlnet"),
                patch.object(agent, "detect_engine_models_root", return_value=forge_models),
                patch.object(agent.urllib.request, "urlopen", side_effect=fake_urlopen),
                patch.object(
                    agent,
                    "discover_local_models",
                    return_value={"checkpoints": ["civitai_xl.safetensors"], "loras": ["detail"], "controlnet": []},
                ),
            ):
                count = agent.sync_gdrive_models_to_engine(gdrive, "forge", 17860, state, stop_ev)

            self.assertEqual(count, 2)
            self.assertTrue((forge_models / "Stable-diffusion" / "civitai_xl.safetensors").is_symlink())
            self.assertTrue((forge_models / "Lora" / "detail.safetensors").is_symlink())
            self.assertTrue(any("refresh-checkpoints" in u for u in refreshed))
            self.assertEqual(state.remote_models["checkpoints"], ["civitai_xl.safetensors"])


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
