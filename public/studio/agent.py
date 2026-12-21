"""
Web-Cenj Cloud GPU Studio Agent (ComfyUI + Stable Diffusion WebUI Forge + Google Drive + Relay/Tunnel)

在 NexGPU 或任意 Linux GPU 实例的终端中运行：
1. 启动后向 Cloudflare Pages (/api/sd) 上报心跳、拉取配置并通过站点读取授权模型
2. 优先自动接管本机已启动的 ComfyUI / SD WebUI Forge 实例（退出时不会关闭被接管的进程）；
   若未检测到，则自动在持久化目录拉取/启动引擎
3. 模型加载优先级：本地持久化目录缓存 → Google Drive (web-cenj-studio/models/checkpoints) → HuggingFace 直链（下载后自动回传缓存到 Google Drive）
4. 自动发现本地引擎的 Checkpoints / LoRAs / ControlNet 并在心跳中上报，供画室后台选择与公开白名单
5. 轮询认领 D1 生图队列（支持 txt2img / img2img / ControlNet / ComfyUI Workflow JSON 与按任务切换底模），实时回报进度并回传成图至 /api/sd-image（自动存入 Google Drive outputs/）
6. 混合模式：通过 Cloudflare Workers HTTPS 中继或 cloudflared 临时隧道提供原生 ComfyUI / Forge UI 访问
7. 按管理员配置的 idle_action（keep / close_tunnel / stop_agent）处理空闲超时；按小时计费实例停机仍收存储费，用完请及时在控制台销毁
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import random
import re
import shutil
import signal
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPException
from pathlib import Path
from typing import Any


def resolve_work_dir() -> Path:
    custom = os.environ.get("WEB_CENJ_WORK_DIR", "").strip()
    if custom:
        return Path(custom)
    for candidate in (
        Path("/workspace/web-cenj-studio"),
        Path("/root/autodl-tmp/web-cenj-studio"),
        Path("/data/web-cenj-studio"),
    ):
        try:
            if candidate.exists() or (candidate.parent.exists() and os.access(candidate.parent, os.W_OK)):
                return candidate
        except OSError:
            continue
    return Path.cwd() / ".sd_work"


WORK_DIR = resolve_work_dir()
MODELS_ROOT = WORK_DIR / "sd_models"
MODELS_DIR = MODELS_ROOT / "checkpoints"
LORAS_DIR = MODELS_ROOT / "loras"
VAE_DIR = MODELS_ROOT / "vae"
CONTROLNET_DIR = MODELS_ROOT / "controlnet"
COMFY_DIR = WORK_DIR / "ComfyUI"
FORGE_DIR = WORK_DIR / "sd-webui-forge"
CLOUDFLARED_BIN = WORK_DIR / "cloudflared"

COMFY_PORT = 8188
FORGE_PORT = 7860
ACTIVE_PORTS: dict[int, int] = {}

USER_AGENT = "web-cenj-studio-agent/2.0"

FORGE_SAMPLER_MAP = {
    "euler": "Euler",
    "euler_ancestral": "Euler a",
    "dpmpp_2m": "DPM++ 2M",
    "dpmpp_sde": "DPM++ SDE",
    "dpmpp_2m_sde": "DPM++ 2M SDE",
    "lcm": "LCM",
    "ddim": "DDIM",
}


class AttachedProcess:
    """Wrapper representing an already-running local engine that must not be killed on exit."""

    attached = True
    returncode: int | None = None

    def __init__(self, kind: str, port: int) -> None:
        self.kind = kind
        self.port = port

    def poll(self) -> int | None:
        return None

    def terminate(self) -> None:
        return None

    def kill(self) -> None:
        return None

    def wait(self, timeout: float | None = None) -> int:
        return 0


def log(msg: str) -> None:
    ts = time.strftime("%H:%M:%S")
    print(f"[{ts}] {msg}", flush=True)


def get_engine_port(kind: str, slot: int) -> int:
    if slot in ACTIVE_PORTS:
        return ACTIVE_PORTS[slot]
    base = FORGE_PORT if kind == "forge" else COMFY_PORT
    return base + slot


def resolve_worker_token() -> str:
    token = os.environ.get("WEB_CENJ_WORKER_TOKEN", "").strip()
    if token:
        return token
    return os.environ.get("SD_WORKER_SECRET", "").strip()


def should_handle_idle(idle_action: str, idle_sec: float, timeout_sec: float) -> str:
    if timeout_sec <= 0 or idle_sec < timeout_sec:
        return "none"
    action = (idle_action or "keep").strip().lower()
    if action == "stop_agent":
        return "stop"
    if action == "close_tunnel":
        return "close_tunnel"
    return "none"


def is_local_port_free(port: int) -> bool:
    import socket

    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.settimeout(0.25)
        if probe.connect_ex(("127.0.0.1", port)) == 0:
            return False
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as binder:
        try:
            binder.bind(("127.0.0.1", port))
            return True
        except OSError:
            return False


def pick_free_local_port(preferred: int) -> int:
    import socket

    for candidate in range(preferred, preferred + 20):
        if candidate in ACTIVE_PORTS.values():
            continue
        if is_local_port_free(candidate):
            return candidate
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def detect_running_engine(kind: str, slot: int = 0) -> int | None:
    """Probe local ports for an already-running ComfyUI or SD WebUI Forge instance."""
    candidates: list[int] = []
    if slot == 0:
        env_key = "WEB_CENJ_FORGE_PORT" if kind == "forge" else "WEB_CENJ_COMFY_PORT"
        raw_port = os.environ.get(env_key, "").strip()
        if raw_port.isdigit():
            p = int(raw_port)
            if 1 <= p <= 65535:
                candidates.append(p)
    default_port = (FORGE_PORT if kind == "forge" else COMFY_PORT) + slot
    if default_port not in candidates:
        candidates.append(default_port)
    # NexGPU / Vast.ai prebuilt images often run Caddy auth proxy on 8188/7860 and raw engine on 18188/17860
    internal_base = 17860 if kind == "forge" else 18188
    if internal_base + slot not in candidates:
        candidates.append(internal_base + slot)
    if slot == 0:
        extra_ports = (9000, 7861, 3000, 3001) if kind == "forge" else (9000, 8189, 3000)
        for extra in extra_ports:
            if extra not in candidates:
                candidates.append(extra)

    probe_path = "/sdapi/v1/sd-models" if kind == "forge" else "/system_stats"
    for port in candidates:
        url = f"http://127.0.0.1:{port}{probe_path}"
        try:
            with urllib.request.urlopen(url, timeout=1.5) as resp:
                if resp.status != 200:
                    continue
                raw = resp.read(65536)
                if isinstance(raw, (bytes, bytearray)):
                    parsed = json.loads(raw.decode("utf-8"))
                    if kind == "forge" and not isinstance(parsed, list):
                        continue
                    if kind != "forge" and not (
                        isinstance(parsed, dict) and ("system" in parsed or "devices" in parsed)
                    ):
                        continue
                return port
        except (OSError, HTTPException, ValueError, TypeError):
            continue
    return None


def _extract_comfy_combo(data: dict[str, Any], node_name: str, field_name: str) -> list[str]:
    try:
        items = data[node_name]["input"]["required"][field_name][0]
        if isinstance(items, list):
            return [str(x).strip() for x in items if str(x).strip()][:200]
    except (KeyError, IndexError, TypeError):
        pass
    return []


def discover_local_models(kind: str, port: int) -> dict[str, list[str]]:
    """Query a local ComfyUI or Forge instance for installed checkpoints, LoRAs, and ControlNets."""
    base = f"http://127.0.0.1:{port}"
    result: dict[str, list[str]] = {"checkpoints": [], "loras": [], "controlnet": []}
    if kind == "forge":
        for key, path, field in (
            ("checkpoints", "/sdapi/v1/sd-models", "title"),
            ("loras", "/sdapi/v1/loras", "name"),
        ):
            try:
                with urllib.request.urlopen(f"{base}{path}", timeout=4) as resp:
                    payload = json.loads(resp.read().decode("utf-8"))
                if isinstance(payload, list):
                    names = [str(item.get(field) or item.get("model_name") or "").strip() for item in payload if isinstance(item, dict)]
                    result[key] = [n for n in names if n][:200]
            except (OSError, HTTPException, ValueError, TypeError):
                pass
        try:
            with urllib.request.urlopen(f"{base}/controlnet/model_list", timeout=4) as resp:
                payload = json.loads(resp.read().decode("utf-8"))
            if isinstance(payload, dict) and isinstance(payload.get("model_list"), list):
                result["controlnet"] = [str(x).strip() for x in payload["model_list"] if str(x).strip()][:200]
        except (OSError, HTTPException, ValueError, TypeError):
            pass
        return result

    for key, node_name, field_name in (
        ("checkpoints", "CheckpointLoaderSimple", "ckpt_name"),
        ("loras", "LoraLoader", "lora_name"),
        ("controlnet", "ControlNetLoader", "control_net_name"),
    ):
        try:
            with urllib.request.urlopen(f"{base}/object_info/{node_name}", timeout=4) as resp:
                payload = json.loads(resp.read().decode("utf-8"))
            if isinstance(payload, dict):
                result[key] = _extract_comfy_combo(payload, node_name, field_name)
        except (OSError, HTTPException, ValueError, TypeError):
            pass
    return result


def query_gpu_info() -> tuple[str, int, int]:
    try:
        out = subprocess.check_output(
            [
                "nvidia-smi",
                "--query-gpu=name,memory.used,memory.total",
                "--format=csv,noheader,nounits",
            ],
            stderr=subprocess.DEVNULL,
            timeout=5,
            text=True,
        ).strip()
        if not out:
            return ("Unknown GPU", 0, 0)
        lines = [line.strip() for line in out.splitlines() if line.strip()]
        first = lines[0].split(",")
        name = first[0].strip()
        if len(lines) > 1:
            name = f"{name} ×{len(lines)}"
        used = sum(int(float(line.split(",")[1])) for line in lines)
        total = sum(int(float(line.split(",")[2])) for line in lines)
        return (name, used, total)
    except (OSError, ValueError, IndexError, subprocess.SubprocessError):
        return ("CPU / 未检测到 GPU", 0, 0)


class ApiClient:
    def __init__(self, site_url: str, token: str) -> None:
        self.site_url = site_url.rstrip("/")
        self.token = token
        self.slot = 0
        self.lease = ""

    def post_sd(self, payload: dict[str, Any], timeout: int = 25) -> dict[str, Any]:
        url = f"{self.site_url}/api/sd"
        if payload.get("action") in ("worker_progress", "worker_fail"):
            payload = dict(payload, lease=self.lease)
        data = json.dumps(payload).encode("utf-8")
        req = urllib.request.Request(
            url,
            data=data,
            method="POST",
            headers={
                "Content-Type": "application/json",
                "X-SD-Worker-Token": self.token,
                "User-Agent": USER_AGENT,
            },
        )
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8")
            result = json.loads(raw) if raw else {}
        if result.get("cancelled") and payload["action"] == "worker_progress":
            raise Cancelled()
        return result

    def upload_image(
        self,
        job_id: str,
        image_bytes: bytes,
        mime: str,
        width: int,
        height: int,
        seed: int,
        model_name: str,
        duration_ms: int,
    ) -> dict[str, Any]:
        url = f"{self.site_url}/api/sd-image"
        req = urllib.request.Request(
            url,
            data=image_bytes,
            method="POST",
            headers={
                "Content-Type": mime,
                "X-SD-Worker-Token": self.token,
                "X-SD-Job-Id": job_id,
                "X-SD-Lease": self.lease,
                "X-SD-Mime": mime,
                "X-SD-Width": str(width),
                "X-SD-Height": str(height),
                "X-SD-Seed": str(seed),
                "X-SD-Model": urllib.parse.quote(model_name, safe=""),
                "X-SD-Duration-Ms": str(duration_ms),
                "User-Agent": USER_AGENT,
            },
        )
        with urllib.request.urlopen(req, timeout=90) as resp:
            raw = resp.read().decode("utf-8")
            return json.loads(raw) if raw else {}


class Cancelled(Exception):
    pass


class GDriveClient:
    """Request only approved models. Google OAuth credentials stay on the server."""

    def __init__(self, api: ApiClient) -> None:
        self.api = api
        self.folders: dict[str, str] = {}
        self.files: dict[str, list[dict]] = {}

    def refresh(self) -> bool:
        if self.folders:
            return True
        try:
            resp = self.api.post_sd({"action": "worker_models", "folder": "checkpoints"})
            if resp.get("enabled"):
                self.folders = {key: key for key in ("checkpoints", "loras", "vae", "controlnet")}
                self.files["checkpoints"] = resp.get("files", [])
                return True
        except (OSError, HTTPException, ValueError, RuntimeError) as exc:
            log(f"Model catalog unavailable: {exc}")
        return False

    def list_files(self, folder_id: str, include_all: bool = False) -> list[dict[str, Any]]:
        cache_key = f"{folder_id}:all" if include_all else folder_id
        if cache_key not in self.files:
            payload: dict[str, Any] = {"action": "worker_models", "folder": folder_id}
            if include_all:
                payload["all"] = True
            resp = self.api.post_sd(payload)
            self.files[cache_key] = resp.get("files", [])
        return self.files[cache_key]

    def download_file(
        self,
        file_id: str,
        dest: Path,
        state: WorkerState,
        label: str,
        folder_name: str = "",
        include_all: bool = False,
    ) -> None:
        dest.parent.mkdir(parents=True, exist_ok=True)
        folder = folder_name or next(
            key.split(":", 1)[0]
            for key, files in self.files.items()
            if any(f["id"] == file_id for f in files)
        )
        item = next(f for f in self.list_files(folder, include_all) if f["id"] == file_id)
        total = int(item.get("size") or 0)
        if total <= 0:
            raise RuntimeError("Drive 未提供有效的模型大小，请检查文件")
        modified = item.get("modifiedTime") or ""
        # Never append to an unrelated URL download or a previous Drive revision.
        version = hashlib.sha256(f"{file_id}:{modified}:{total}".encode()).hexdigest()[:16]
        tmp = dest.with_name(f"{dest.name}.{version}.drive.part")
        req_body: dict[str, Any] = {"action": "worker_models", "folder": folder, "file_id": file_id}
        if include_all:
            req_body["all"] = True
        if modified:
            req_body["modifiedTime"] = modified
        max_attempts = 4
        for attempt in range(1, max_attempts + 1):
            offset = tmp.stat().st_size if tmp.exists() and modified else 0
            if offset >= total:
                offset = 0
            req = urllib.request.Request(
                self.api.site_url + "/api/sd",
                data=json.dumps({**req_body, "offset": offset}).encode(),
                method="POST",
                headers={
                    "Content-Type": "application/json",
                    "X-SD-Worker-Token": self.api.token,
                    "User-Agent": USER_AGENT,
                },
            )
            mib = 1024 ** 2
            state.set(drive_progress=f"正在连接 Google Drive · {label} · 第 {attempt} 次")
            log(f"Drive {label}: {offset/mib:.1f}/{total/mib:.1f} MiB, attempt {attempt}/{max_attempts}, waiting for response")
            try:
                with urllib.request.urlopen(req, timeout=120) as resp:
                    if resp.status == 206:
                        if resp.headers.get("Content-Range") != f"bytes {offset}-{total-1}/{total}":
                            raise RuntimeError("Drive 续传范围不匹配，已保留原分片")
                    elif resp.status == 200:
                        if offset:
                            log("Drive returned the full model, restarting without appending")
                        offset = 0
                    else:
                        raise RuntimeError(f"Drive HTTP {resp.status}")
                    mime = resp.headers.get("Content-Type", "").lower()
                    if "text/html" in mime or "application/json" in mime:
                        raise RuntimeError(f"Drive 返回了 {mime}，未写入模型")
                    free = shutil.disk_usage(dest.parent).free
                    if free < total - offset:
                        raise RuntimeError(f"模型磁盘空间不足，剩余 {free/mib:.0f} MiB，还需 {(total-offset)/mib:.0f} MiB")
                    downloaded = offset
                    start = time.monotonic()
                    last_report = start - 5
                    with open(tmp, "ab" if offset else "wb") as out:
                        while buf := resp.read(1024 * 1024):
                            if downloaded + len(buf) > total:
                                raise RuntimeError("Drive 返回数据超过模型大小")
                            out.write(buf)
                            downloaded += len(buf)
                            now = time.monotonic()
                            if now - last_report >= 5 or downloaded == total:
                                speed = (downloaded-offset) / mib / max(0.01, now-start)
                                msg = (f"Drive {downloaded*100/total:.1f}% · {downloaded/mib:.1f}/{total/mib:.1f} MiB"
                                       f" · {speed:.1f} MiB/s · {label}")
                                state.set(drive_progress=msg)
                                log(msg)
                                last_report = now
                    if downloaded != total:
                        raise OSError(f"Google Drive 传输中断（{downloaded}/{total} 字节）")
                break
            except urllib.error.HTTPError as exc:
                detail = ""
                try:
                    detail = exc.read(512).decode("utf-8", errors="ignore").strip()
                except OSError:
                    detail = ""
                if exc.code in (401, 403, 404, 409, 416) or attempt >= max_attempts:
                    raise RuntimeError(f"{exc}" + (f" ({detail[:160]})" if detail else "")) from exc
                delay = min(10, 2 * attempt)
                log(
                    f"Google Drive download interrupted ({exc}"
                    + (f": {detail[:120]}" if detail else "")
                    + f"), retrying in {delay}s ..."
                )
                time.sleep(delay)
            except (OSError, HTTPException, ValueError) as exc:
                if attempt >= max_attempts:
                    raise
                delay = min(10, 2 * attempt)
                log(f"Google Drive download interrupted ({exc}), retrying in {delay}s ...")
                time.sleep(delay)
            finally:
                state.set(drive_progress="")
        tmp.replace(dest)
        log(f"Downloaded from Google Drive: {dest} ({dest.stat().st_size / (1024 * 1024):.1f} MB)")

    def upload_resumable(self, src: Path, parent_id: str, state: WorkerState) -> None:
        """大文件（如 6GB SDXL 模型）断点续传回存到 Google Drive，供后续冷启动高速拉取。"""
        if not parent_id or not self.refresh() or not src.exists():
            return
        total_size = src.stat().st_size
        if total_size <= 0:
            return
        log(f"Caching {src.name} ({total_size / (1024 * 1024):.1f} MB) to Google Drive ...")
        state.set(status_message=f"正在将模型 {src.name} 缓存至 Google Drive…")
        upload_url = self.api.post_sd(
            {"action": "worker_models", "operation": "cache", "name": src.name, "size": total_size}
        ).get("url")
        if not upload_url:
            return

        chunk_size = 32 * 1024 * 1024
        offset = 0
        with open(src, "rb") as f:
            while offset < total_size:
                chunk = f.read(chunk_size)
                if not chunk:
                    break
                end = offset + len(chunk) - 1
                put_req = urllib.request.Request(
                    upload_url,
                    data=chunk,
                    method="PUT",
                    headers={
                        "Content-Type": "application/octet-stream",
                        "Content-Length": str(len(chunk)),
                        "Content-Range": f"bytes {offset}-{end}/{total_size}",
                    },
                )
                try:
                    with urllib.request.urlopen(put_req, timeout=180) as r:
                        _ = r.read()
                except urllib.error.HTTPError as err:
                    if err.code != 308:
                        raise
                offset = end + 1
                pct = int(offset * 100 / total_size)
                state.set(status_message=f"正在缓存模型至 Google Drive ({pct}%)…")
        log(f"Cached {src.name} to Google Drive successfully.")


class WorkerState:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.gpu_count = 1
        self.status = "starting"
        self.active_engine = "comfyui"
        self.loaded_model = ""
        self.tunnel_url = ""
        self.secondary_url = ""
        self.drive_progress = ""
        self.status_message = "云端 GPU 连接器已启动，正在初始化…"
        self.current_job_id = ""
        self.stop_requested = False
        self.tunnel_requested = False
        self.idle_timeout_min = 15
        self.idle_action = "keep"
        self.remote_models: dict[str, list[str]] = {}
        self.config: dict[str, Any] = {}
        self.model_spec: dict[str, str] = {}

    def set(self, **kwargs: Any) -> None:
        with self.lock:
            for k, v in kwargs.items():
                setattr(self, k, v)

    def snapshot(self) -> dict[str, Any]:
        with self.lock:
            return {
                "gpu_count": self.gpu_count,
                "status": self.status,
                "active_engine": self.active_engine,
                "loaded_model": self.loaded_model,
                "tunnel_url": self.tunnel_url,
                "secondary_url": self.secondary_url,
                "status_message": self.drive_progress if self.drive_progress and self.status in ("starting", "ready") else self.status_message,
                "current_job_id": self.current_job_id,
                "stop_requested": self.stop_requested,
                "tunnel_requested": self.tunnel_requested,
                "idle_timeout_min": self.idle_timeout_min,
                "idle_action": self.idle_action,
                "remote_models": self.remote_models,
            }


def build_gateway(port: int, key: str, activity=None):
    """Gate the native UI, including its websocket and API routes."""
    import asyncio
    import secrets

    from aiohttp import ClientSession, ClientTimeout, WSMsgType, web

    async def relay(src, dst):
        async for message in src:
            if message.type == WSMsgType.TEXT:
                await dst.send_str(message.data)
            elif message.type == WSMsgType.BINARY:
                await dst.send_bytes(message.data)

    frame_policy = "frame-ancestors https://web-cenj.pages.dev"

    async def handle(request):
        origin = request.headers.get("Origin")
        if origin and origin != f"https://{request.host}":
            raise web.HTTPForbidden()
        if request.headers.get("Sec-Fetch-Site") == "cross-site" and request.path != "/_studio":
            raise web.HTTPForbidden()
        if request.path == "/_studio" and request.method == "GET":
            return web.Response(
                content_type="text/html",
                headers={"Cache-Control": "no-store", "Content-Security-Policy": frame_policy},
                text="""
            <meta charset="utf-8"><body>正在验证画室会话…<script>
            const body=location.hash.slice(1);
            history.replaceState(null,"","/_studio");
            fetch("/_studio",{method:"POST",body,headers:{"X-Studio-Embed":window===top?"0":"1"}})
              .then(r=>r.ok?fetch("/_studio/check"):r)
              .then(r=>{
                if(r.ok) location.replace("/");
                else document.body.textContent="登录受限，请从画室用独立窗口打开。";
              }).catch(()=>document.body.textContent="连接失败，请回画室重试。")
            </script>""",
            )
        if request.path == "/_studio" and request.method == "POST":
            if not secrets.compare_digest(await request.read(), key.encode()):
                raise web.HTTPForbidden()
            response = web.Response(status=204)
            policy = "None; Partitioned" if request.headers.get("X-Studio-Embed") == "1" else "Strict"
            response.headers["Set-Cookie"] = (
                f"studio_gate={key}; Path=/; Secure; HttpOnly; Max-Age=3600; SameSite={policy}"
            )
            response.headers["Cache-Control"] = "no-store"
            return response
        if not secrets.compare_digest(request.cookies.get("studio_gate", "").encode(), key.encode()):
            raise web.HTTPForbidden()
        if request.path == "/_studio/check":
            return web.Response(status=204, headers={"Cache-Control": "no-store"})
        if activity is not None and request.method in ("POST", "PUT", "PATCH", "DELETE"):
            activity[0] = time.monotonic()
        target = f"http://127.0.0.1:{port}{request.raw_path}"
        headers = {
            k: v
            for k, v in request.headers.items()
            if k.lower() in ("content-type", "accept", "range", "if-none-match", "if-modified-since")
        }
        headers["Accept-Encoding"] = "identity"
        if re.fullmatch(r"[a-z0-9-]+\.trycloudflare\.com", request.host):
            headers.update({"Host": request.host, "X-Forwarded-Proto": "https"})
        async with ClientSession(timeout=ClientTimeout(total=None), auto_decompress=False) as client:
            if request.headers.get("Upgrade", "").lower() == "websocket":
                async with client.ws_connect(target, max_msg_size=0) as remote:
                    ws = web.WebSocketResponse(max_msg_size=0)
                    await ws.prepare(request)
                    tasks = [asyncio.create_task(relay(ws, remote)), asyncio.create_task(relay(remote, ws))]
                    _, pending = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
                    for task in pending:
                        task.cancel()
                    await asyncio.gather(*tasks, return_exceptions=True)
                    return ws
            async with client.request(
                request.method,
                target,
                headers=headers,
                data=request.content if request.can_read_body else None,
                allow_redirects=False,
            ) as upstream:
                response = web.StreamResponse(
                    status=upstream.status,
                    headers={
                        k: v
                        for k, v in upstream.headers.items()
                        if k.lower()
                        not in (
                            "connection",
                            "transfer-encoding",
                            "set-cookie",
                            "keep-alive",
                            "access-control-allow-origin",
                            "x-frame-options",
                        )
                    },
                )
                response.headers["Cache-Control"] = "private, no-store"
                response.headers.add("Content-Security-Policy", frame_policy)
                await response.prepare(request)
                async for buf in upstream.content.iter_any():
                    await response.write(buf)
                return response

    app = web.Application()
    app.router.add_route("*", "/{path:.*}", handle)
    return app


def start_gateway(port: int, key: str, activity) -> int:
    import asyncio

    from aiohttp import web

    loop = asyncio.new_event_loop()

    async def start():
        runner = web.AppRunner(build_gateway(port, key, activity), access_log=None)
        await runner.setup()
        site = web.TCPSite(runner, "127.0.0.1", 0)
        await site.start()
        return runner.addresses[0][1]

    threading.Thread(target=loop.run_forever, daemon=True).start()
    return asyncio.run_coroutine_threadsafe(start(), loop).result(timeout=10)


def prepare_forge_html(html: bytes) -> bytes:
    """Load the trusted canvas dependency before Gradio dispatches its load callbacks."""
    if b"</head>" not in html:
        return html
    script = re.search(
        rb'\\u003cscript src=\\"(file=/[a-zA-Z0-9_./-]+/modules_forge/forge_canvas/canvas\.min\.js\?[0-9.]+)\\"\\u003e\\u003c/script\\u003e',
        html,
    )
    if not script:
        return html
    tag = b'<script src="' + script.group(1) + b'"></script>'
    return html.replace(script.group(), b"", 1).replace(b"</head>", tag + b"</head>", 1)


async def relay_session(relay, link, client):
    import asyncio
    import struct

    from aiohttp import WSMsgType

    pending = {}

    async def forward(item, queue):
        idx = item["id"]

        async def send(**kw):
            await link.send_json(dict(id=idx, **kw))

        async def binary(data):
            await link.send_bytes(struct.pack(">I", idx) + data)

        try:
            path = item["path"]
            if not path.startswith("/") or path.startswith("//") or "\\" in path:
                raise ValueError("path")
            target = f"http://127.0.0.1:{relay.port}" + path
            if item.get("ws"):
                async with client.ws_connect(target, max_msg_size=16 * 1024**2, autoping=True) as remote:

                    async def upstream():
                        while True:
                            msg = await queue.get()
                            if "text" in msg:
                                await remote.send_str(msg["text"])
                            else:
                                await remote.send_bytes(msg["data"])

                    async def downstream():
                        async for msg in remote:
                            if msg.type == WSMsgType.TEXT:
                                await send(text=msg.data)
                            elif msg.type == WSMsgType.BINARY:
                                await binary(msg.data)

                    tasks = [asyncio.create_task(c()) for c in (upstream, downstream)]
                    try:
                        await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
                    finally:
                        for task in tasks:
                            task.cancel()
                        await asyncio.gather(*tasks, return_exceptions=True)
            else:
                body = bytearray()
                while True:
                    frame = await queue.get()
                    if frame.get("end"):
                        break
                    body.extend(frame["data"])
                    if len(body) > 32 * 1024**2:
                        raise ValueError("body")
                headers = item["headers"]
                headers.update(
                    {"Host": relay.host, "X-Forwarded-Proto": "https", "Accept-Encoding": "identity"}
                )
                if item["method"] in ("POST", "PUT", "PATCH", "DELETE"):
                    relay.last_activity[0] = time.monotonic()
                async with client.request(
                    item["method"], target, headers=headers, data=body or None, allow_redirects=False
                ) as response:
                    allowed = (
                        "content-type",
                        "content-disposition",
                        "content-range",
                        "accept-ranges",
                        "etag",
                        "last-modified",
                    )
                    result = {k.lower(): v for k, v in response.headers.items() if k.lower() in allowed}
                    if 300 <= response.status < 400 and response.headers.get("Location"):
                        location = urllib.parse.urlsplit(response.headers["Location"])
                        if location.netloc in ("", relay.host, f"127.0.0.1:{relay.port}"):
                            result["location"] = urllib.parse.urlunsplit(
                                ("https", relay.host, location.path, location.query, location.fragment)
                            )
                    await send(status=response.status, headers=result)
                    if path.split("?", 1)[0] == "/" and response.content_type == "text/html":
                        html = prepare_forge_html(await response.read())
                        for offset in range(0, len(html), 65536):
                            await binary(html[offset : offset + 65536])
                            await asyncio.sleep(0.004)
                    else:
                        async for chunk in response.content.iter_chunked(65536):
                            await binary(chunk)
                            if len(chunk) >= 32768:
                                await asyncio.sleep(0.004)
            await send(end=True)
        except Exception as exc:  # noqa: BLE001 - isolate per-request failures
            log(f"Relay request failed: {type(exc).__name__}")
            if not link.closed:
                await send(failed=True, end=True)
        finally:
            pending.pop(idx, None)

    async def keepalive():
        while True:
            await asyncio.sleep(12)
            await link.send_str("ping")

    ping = asyncio.create_task(keepalive())
    try:
        while not relay.stop_event.is_set():
            msg = await link.receive(timeout=35)
            if msg.type == WSMsgType.BINARY:
                frame = {"id": struct.unpack(">I", msg.data[:4])[0], "data": msg.data[4:]}
            elif msg.type == WSMsgType.TEXT:
                if msg.data == "pong":
                    continue
                frame = json.loads(msg.data)
            else:
                break
            idx = frame["id"]
            if "path" in frame:
                queue = asyncio.Queue(maxsize=256)
                pending[idx] = (asyncio.create_task(forward(frame, queue)), queue)
            elif idx in pending:
                task, queue = pending[idx]
                if frame.get("cancel"):
                    task.cancel()
                else:
                    await queue.put(frame)
    finally:
        tasks = [ping] + [task for task, _ in pending.values()]
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)


class EngineRelay:
    def __init__(self, api, kind, port, last_activity):
        self.api, self.port, self.last_activity = api, port, last_activity
        self.host = f"cenj-{kind}.cenjing.workers.dev"
        self.key = os.urandom(32).hex()
        self.stop_event = threading.Event()
        self.online = False
        self.started = time.monotonic()
        self.loop = self.task = None
        threading.Thread(target=self.run, daemon=True).start()

    def run(self):
        import asyncio

        try:
            asyncio.run(self.connect())
        except asyncio.CancelledError:
            pass

    async def connect(self):
        import asyncio

        import aiohttp

        self.loop, self.task = asyncio.get_running_loop(), asyncio.current_task()
        delay = 2
        logged_failure = False
        while not self.stop_event.is_set():
            try:
                async with (
                    aiohttp.ClientSession(
                        timeout=aiohttp.ClientTimeout(total=None, sock_connect=12),
                        cookie_jar=aiohttp.DummyCookieJar(),
                        trust_env=True,
                    ) as client,
                    client.ws_connect(
                        "wss://" + self.host + "/_studio/agent",
                        headers={"X-SD-Worker-Token": self.api.token, "X-Gate": self.key},
                        max_msg_size=16 * 1024**2,
                    ) as link,
                ):
                    if await link.receive_str(timeout=12) != "ready":
                        raise ConnectionError("Relay handshake failed")
                    self.online = True
                    logged_failure = False
                    delay = 2
                    log(f"Cloudflare Worker Relay connected ({self.host})")
                    await relay_session(self, link, client)
            except Exception as exc:  # noqa: BLE001 - reconnect on transport errors
                if not logged_failure:
                    status = getattr(exc, "status", None)
                    detail = f", HTTP {status}" if status else ""
                    log(
                        f"Worker Relay unavailable ({type(exc).__name__}{detail}), "
                        "will fall back to Cloudflare Quick Tunnel if auto mode is enabled"
                    )
                    logged_failure = True
            finally:
                self.online = False
            await asyncio.sleep(delay)
            delay = min(180, delay * 2)

    def stop(self):
        self.stop_event.set()
        if self.loop and not self.loop.is_closed():
            try:
                self.loop.call_soon_threadsafe(self.task.cancel)
            except RuntimeError:
                pass


class NativeConnection:
    def __init__(self, api, state, field):
        self.api, self.state, self.field = api, state, field
        self.quick = TunnelManager(state, field)
        self.last_activity = self.quick.last_activity
        self.relay = None

    def sync(self, enabled, kind, port, mode):
        if not enabled or mode == "quick":
            if self.relay:
                self.stop()
            self.quick.sync(enabled, port)
            return
        if not self.relay:
            try:
                ensure_aiohttp()
                self.relay = EngineRelay(self.api, kind, port, self.last_activity)
            except (OSError, ImportError, subprocess.SubprocessError) as exc:
                log(f"Relay unavailable: {type(exc).__name__}")
                self.quick.sync(mode == "auto", port)
                return
        if self.relay.online:
            self.quick.sync(False, port)
            self.state.set(**{self.field: f"https://{self.relay.host}/_studio#{self.relay.key}"})
        else:
            fallback = mode == "auto" and time.monotonic() - self.relay.started > 15
            self.quick.sync(fallback, port)
            if not fallback:
                self.state.set(**{self.field: ""})

    def stop(self):
        if self.relay:
            self.relay.stop()
        self.relay = None
        self.quick.stop()


class TunnelManager:
    """按需下载并动态启停 Cloudflare Quick Tunnel（trycloudflare.com）。"""

    def __init__(self, state: WorkerState, field="tunnel_url") -> None:
        self.field = field
        self.state = state
        self.proc: subprocess.Popen[str] | None = None
        self.target_port: int | None = None
        self.gateway_port: int | None = None
        self.key = os.urandom(32).hex()
        self.last_activity = [time.monotonic()]
        self._fail_streak = 0
        self._next_retry_at = 0.0

    def ensure_binary(self) -> bool:
        if CLOUDFLARED_BIN.exists() and os.access(CLOUDFLARED_BIN, os.X_OK):
            return True
        url = "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64"
        log(f"Downloading cloudflared from {url}")
        tmp = CLOUDFLARED_BIN.with_suffix(".part")
        try:
            urllib.request.urlretrieve(url, tmp)
            tmp.chmod(0o755)
            tmp.replace(CLOUDFLARED_BIN)
            return True
        except (OSError, HTTPException) as exc:
            log(f"Failed to download cloudflared: {exc}")
            if tmp.exists():
                tmp.unlink(missing_ok=True)
            return False

    def sync(self, want_open: bool, port: int) -> None:
        if want_open:
            if self.proc is not None:
                if self.proc.poll() is None and self.target_port == port:
                    return
                exited_code = self.proc.poll()
                if exited_code is not None:
                    self._fail_streak += 1
                    backoff = min(60.0, 5.0 * (2 ** min(self._fail_streak - 1, 4)))
                    self._next_retry_at = time.monotonic() + backoff
                    log(
                        f"Cloudflare Quick Tunnel exited (code {exited_code}); "
                        f"retrying in {backoff:.0f}s"
                    )
                    self.proc = None
                    self.target_port = None
                    self.state.set(**{self.field: ""})
                    return
                self.stop()
            if time.monotonic() < self._next_retry_at:
                return
            if not self.ensure_binary():
                self._fail_streak += 1
                self._next_retry_at = time.monotonic() + min(60.0, 10.0 * self._fail_streak)
                return
            log(f"Starting Cloudflare Quick Tunnel for 127.0.0.1:{port}")
            if self.gateway_port is None:
                try:
                    ensure_aiohttp()
                    self.gateway_port = start_gateway(port, self.key, self.last_activity)
                except (ImportError, OSError, RuntimeError, subprocess.SubprocessError) as exc:
                    log(f"Tunnel closed because authentication gateway is unavailable: {exc}")
                    self._fail_streak += 1
                    self._next_retry_at = time.monotonic() + 30.0
                    return
            self.target_port = port
            self.proc = subprocess.Popen(
                [
                    str(CLOUDFLARED_BIN),
                    "tunnel",
                    "--url",
                    f"http://127.0.0.1:{self.gateway_port}",
                    "--no-autoupdate",
                ],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE,
                text=True,
                bufsize=1,
            )
            threading.Thread(target=self._watch_stderr, args=(self.proc,), daemon=True).start()
        else:
            self._fail_streak = 0
            self._next_retry_at = 0.0
            if self.proc is not None:
                self.stop()

    def _watch_stderr(self, proc: subprocess.Popen[str]) -> None:
        pattern = re.compile(r"(https://[a-z0-9-]+\.trycloudflare\.com)", re.IGNORECASE)
        if not proc.stderr:
            return
        got_url = False
        last_err = ""
        for line in proc.stderr:
            m = pattern.search(line)
            if m:
                url = m.group(1)
                if self.proc is proc:
                    got_url = True
                    self._fail_streak = 0
                    self._next_retry_at = 0.0
                    log("Cloudflare Quick Tunnel ready")
                    self.state.set(**{self.field: f"{url}/_studio#{self.key}"})
            elif "ERR " in line or "failed" in line.lower() or "429" in line:
                last_err = line.strip()[:180]
        if not got_url and last_err:
            log(f"Quick Tunnel stderr: {last_err}")
        if self.proc is proc:
            self.state.set(**{self.field: ""})

    def stop(self) -> None:
        if self.proc is not None:
            if self.proc.poll() is None:
                log("Stopping Cloudflare Quick Tunnel")
                try:
                    self.proc.terminate()
                    self.proc.wait(timeout=5)
                except (OSError, subprocess.TimeoutExpired):
                    try:
                        self.proc.kill()
                    except OSError as err:
                        log(f"Tunnel already stopped: {err}")
            self.proc = None
            self.target_port = None
        self.state.set(**{self.field: ""})


COMMON_CHECKPOINT_DIRS = (
    Path("/workspace/ComfyUI/models/checkpoints"),
    Path("/opt/workspace-internal/ComfyUI/models/checkpoints"),
    Path("/workspace/stable-diffusion-webui-forge/models/Stable-diffusion"),
    Path("/workspace/sd-webui-forge/models/Stable-diffusion"),
    Path("/workspace/stable-diffusion-webui/models/Stable-diffusion"),
    Path("/workspace/models/checkpoints"),
)


def build_download_candidate_urls(url: str) -> list[str]:
    clean = url.strip()
    if not clean:
        return []
    candidates: list[str] = []
    hf_prefix = "https://huggingface.co/"
    if clean.startswith(hf_prefix):
        suffix = clean[len(hf_prefix) :]
        custom_ep = os.environ.get("HF_ENDPOINT", "").strip().rstrip("/")
        if custom_ep:
            candidates.append(f"{custom_ep}/{suffix}")
        candidates.append(clean)
        mirror_url = f"https://hf-mirror.com/{suffix}"
        if mirror_url not in candidates:
            candidates.append(mirror_url)
    else:
        candidates.append(clean)
    return candidates


def download_with_progress(
    url: str,
    dest: Path,
    state: WorkerState,
    label: str,
    max_attempts: int = 10,
    retry_delay_base: float = 2.0,
) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(dest.suffix + ".part")
    candidates = build_download_candidate_urls(url)
    if not candidates:
        raise ValueError("模型下载链接为空")

    expected_total = 0
    url_idx = 0
    chunk_size = 1024 * 1024

    for attempt in range(1, max_attempts + 1):
        existing = tmp.stat().st_size if tmp.exists() else 0
        if expected_total > 0 and existing == expected_total:
            break
        if expected_total > 0 and existing > expected_total:
            tmp.unlink(missing_ok=True)
            existing = 0

        active_url = candidates[url_idx % len(candidates)]
        headers = {"User-Agent": USER_AGENT, "Accept": "*/*"}
        if existing > 0:
            headers["Range"] = f"bytes={existing}-"
            log(
                f"Resuming model {label} from {existing / (1024 * 1024):.1f} MB "
                f"via {active_url} (attempt {attempt}/{max_attempts})"
            )
        else:
            log(f"Downloading model {label} from {active_url} (attempt {attempt}/{max_attempts})")

        req = urllib.request.Request(active_url, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                code = getattr(resp, "status", None) or resp.getcode() or 200
                if code == 206 and existing > 0:
                    cr = resp.headers.get("Content-Range") or ""
                    m = re.search(r"/(\d+)\s*$", cr)
                    cl = int(resp.headers.get("Content-Length") or 0)
                    total = int(m.group(1)) if m else ((existing + cl) if cl > 0 else expected_total)
                    open_mode = "ab"
                    downloaded = existing
                else:
                    total = int(resp.headers.get("Content-Length") or 0)
                    open_mode = "wb"
                    downloaded = 0
                    existing = 0

                if total > 0:
                    expected_total = total

                last_report = 0.0
                last_console_log = time.time()
                with open(tmp, open_mode) as out:
                    while True:
                        buf = resp.read(chunk_size)
                        if not buf:
                            break
                        out.write(buf)
                        downloaded += len(buf)
                        now = time.time()
                        if now - last_report >= 3.0:
                            last_report = now
                            mb_done = downloaded / (1024 * 1024)
                            if expected_total > 0:
                                pct = int(downloaded * 100 / expected_total)
                                mb_total = expected_total / (1024 * 1024)
                                state.set(
                                    status_message=f"正在下载模型 {label} ({pct}% · {mb_done:.0f}/{mb_total:.0f} MB)"
                                )
                                if now - last_console_log >= 15.0:
                                    last_console_log = now
                                    log(
                                        f"Model download {label}: {pct}% ({mb_done:.0f}/{mb_total:.0f} MB)"
                                    )
                            else:
                                state.set(status_message=f"正在下载模型 {label} ({mb_done:.0f} MB)")
                                if now - last_console_log >= 15.0:
                                    last_console_log = now
                                    log(f"Model download {label}: {mb_done:.0f} MB")

                if expected_total > 0 and downloaded < expected_total:
                    raise OSError(f"远端提前关闭连接（已接收 {downloaded}/{expected_total} 字节）")
            break
        except urllib.error.HTTPError as http_err:
            if http_err.code == 416:
                cr = (http_err.headers.get("Content-Range") if http_err.headers else "") or ""
                m = re.search(r"/(\d+)\s*$", cr)
                if m and existing > 0 and existing == int(m.group(1)):
                    expected_total = existing
                    break
                tmp.unlink(missing_ok=True)
                expected_total = 0
                continue
            if http_err.code in (401, 403, 404) and len(candidates) == 1:
                raise
            if len(candidates) > 1:
                url_idx += 1
            if attempt >= max_attempts:
                raise RuntimeError(
                    f"下载模型 {label} 失败（HTTP {http_err.code}，已重试 {max_attempts} 次）"
                ) from http_err
            delay = min(15.0, retry_delay_base * attempt)
            log(f"HTTP {http_err.code} while downloading {label}; retrying in {delay:.0f}s ...")
            if delay > 0:
                time.sleep(delay)
        except (OSError, HTTPException, ValueError) as exc:
            now_size = tmp.stat().st_size if tmp.exists() else 0
            made_progress = now_size > existing
            if not made_progress and len(candidates) > 1:
                url_idx += 1
            if attempt >= max_attempts:
                raise RuntimeError(
                    f"下载模型 {label} 失败（已重试 {max_attempts} 次，已保留 {now_size / (1024 * 1024):.1f} MB 分片，重跑命令可继续断点续传）: {exc}"
                ) from exc
            delay = min(15.0, retry_delay_base * attempt)
            state.set(
                status_message=(
                    f"模型下载连接波动，{delay:.0f}s 后自动断点续传 "
                    f"({now_size / (1024 * 1024):.0f} MB · {attempt}/{max_attempts})…"
                )
            )
            log(
                f"Download interrupted ({type(exc).__name__}: {exc}); "
                f"saved {now_size / (1024 * 1024):.1f} MB, resuming in {delay:.0f}s ..."
            )
            if delay > 0:
                time.sleep(delay)

    if not tmp.exists():
        raise RuntimeError(f"模型临时文件缺失: {tmp}")
    tmp.replace(dest)
    log(f"Model ready: {dest} ({dest.stat().st_size / (1024 * 1024):.1f} MB)")


def ensure_checkpoint(
    model_spec: dict[str, str],
    gdrive: GDriveClient,
    state: WorkerState,
    allow_empty: bool = False,
) -> Path:
    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    filename = (model_spec.get("filename") or "sd_xl_turbo_1.0_fp16.safetensors").strip()
    url = (model_spec.get("url") or "").strip()

    if Path(filename).name != filename or not filename.lower().endswith(".safetensors"):
        if allow_empty:
            return Path(filename or "attached")
        raise ValueError("无效模型文件名")

    def cache_checkpoint(path: Path) -> None:
        def cache_bg() -> None:
            try:
                if not gdrive.refresh() or gdrive.list_files("checkpoints"):
                    return
                gdrive.upload_resumable(path, "checkpoints", state)
            except (OSError, HTTPException, ValueError, RuntimeError) as exc:
                log(f"Background model cache to Google Drive skipped: {exc}")

        threading.Thread(target=cache_bg, daemon=True).start()

    # 1. 本地持久化工作目录或镜像预置模型目录缓存
    dest = MODELS_DIR / filename
    for candidate in (dest, *(d / filename for d in COMMON_CHECKPOINT_DIRS)):
        try:
            if candidate.exists() and candidate.stat().st_size > 100 * 1024 * 1024:
                log(f"Reusing cached model: {candidate}")
                state.set(loaded_model=candidate.name)
                cache_checkpoint(candidate)
                return candidate
        except OSError:
            continue

    # 2. 已接管本机现成引擎时直接使用本机已有模型，无需请求远端模型目录或下载
    if allow_empty:
        return Path(filename)

    # 3. Google Drive (web-cenj-studio/models/checkpoints) 高速拉取
    ckpt_folder = gdrive.folders.get("checkpoints", "") if gdrive.refresh() else ""
    if ckpt_folder:
        try:
            drive_files = gdrive.list_files(ckpt_folder)
            matched = next(
                (f for f in drive_files if str(f.get("name", "")).lower() == filename.lower()),
                None,
            )
            if not matched and not url:
                matched = next(
                    (f for f in drive_files if str(f.get("name", "")).lower().endswith(".safetensors")),
                    None,
                )
            if matched and matched.get("id"):
                target_name = str(matched["name"])
                target_path = MODELS_DIR / target_name
                gdrive.download_file(str(matched["id"]), target_path, state, target_name)
                state.set(loaded_model=target_name)
                return target_path
        except (OSError, HTTPException, ValueError, RuntimeError) as exc:
            log(f"Google Drive checkpoint lookup/download failed, falling back to URL: {exc}")

    # 4. 直链断点续传下载（HuggingFace + 镜像回退），并在 Google Drive 已启用时自动异步回传缓存
    if not url:
        raise RuntimeError(f"未在 Google Drive checkpoints/ 找到 {filename}，且未配置模型下载直链")

    state.set(status_message=f"正在下载模型 {filename}…")
    download_with_progress(url, dest, state, filename)
    state.set(loaded_model=dest.name)

    if ckpt_folder:
        cache_checkpoint(dest)

    return dest


def sync_gdrive_aux_models(
    gdrive: GDriveClient, state: WorkerState
) -> tuple[list[Path], list[Path], list[Path]]:
    """同步 Google Drive 中的 LoRA、VAE 与 ControlNet 文件到本地目录。"""
    loras: list[Path] = []
    vaes: list[Path] = []
    controlnets: list[Path] = []
    if not state.config.get("aux_models") or not gdrive.refresh():
        return (loras, vaes, controlnets)

    for key, target_dir, out_list in (
        ("loras", LORAS_DIR, loras),
        ("vae", VAE_DIR, vaes),
        ("controlnet", CONTROLNET_DIR, controlnets),
    ):
        folder_id = gdrive.folders.get(key, "")
        if not folder_id:
            continue
        target_dir.mkdir(parents=True, exist_ok=True)
        try:
            for item in gdrive.list_files(folder_id):
                name = str(item.get("name") or "")
                fid = str(item.get("id") or "")
                if not fid or Path(name).name != name or not name.lower().endswith(".safetensors"):
                    continue
                dest = target_dir / name
                if not dest.exists():
                    gdrive.download_file(fid, dest, state, f"{key}/{name}")
                out_list.append(dest)
        except (OSError, HTTPException, ValueError, RuntimeError) as exc:
            log(f"Sync {key} from Google Drive failed: {exc}")

    return (loras, vaes, controlnets)


def detect_engine_models_root(kind: str, port: int) -> Path | None:
    """Locate the active Forge or ComfyUI models/ root directory."""
    if kind == "forge":
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/sdapi/v1/sd-models", timeout=4) as resp:
                payload = json.loads(resp.read().decode("utf-8"))
            if isinstance(payload, list):
                for item in payload:
                    if isinstance(item, dict) and isinstance(item.get("filename"), str):
                        p = Path(item["filename"])
                        if p.parent.parent.is_dir():
                            return p.parent.parent
        except (OSError, HTTPException, ValueError, TypeError):
            pass
        candidates = (
            Path("/workspace/stable-diffusion-webui-forge/models"),
            Path("/workspace/sd-webui-forge/models"),
            Path("/workspace/stable-diffusion-webui/models"),
            Path("/opt/workspace-internal/stable-diffusion-webui-forge/models"),
            Path("/opt/stable-diffusion-webui-forge/models"),
            FORGE_DIR / "models",
        )
    else:
        candidates = (
            Path("/workspace/ComfyUI/models"),
            Path("/opt/workspace-internal/ComfyUI/models"),
            Path("/opt/ComfyUI/models"),
            COMFY_DIR / "models",
        )
    for cand in candidates:
        try:
            if cand.is_dir():
                return cand
        except OSError:
            continue
    return None


def sync_gdrive_models_to_engine(
    gdrive: GDriveClient,
    kind: str,
    port: int,
    state: WorkerState,
    shutdown_event: threading.Event,
) -> int:
    """Sync checkpoints/loras/vae/controlnet from Google Drive and symlink into the live engine."""
    if not gdrive.refresh():
        log("Drive 同步跳过 · 未获取模型目录，请检查画室的 Drive 配置与授权")
        return 0
    models_root = detect_engine_models_root(kind, port)
    if not models_root:
        log(f"Skipping Drive model sync: could not locate {kind} models directory")
        return 0

    folder_map = (
        (
            ("checkpoints", MODELS_DIR, models_root / "Stable-diffusion"),
            ("loras", LORAS_DIR, models_root / "Lora"),
            ("vae", VAE_DIR, models_root / "VAE"),
            ("controlnet", CONTROLNET_DIR, models_root / "ControlNet"),
        )
        if kind == "forge"
        else (
            ("checkpoints", MODELS_DIR, models_root / "checkpoints"),
            ("loras", LORAS_DIR, models_root / "loras"),
            ("vae", VAE_DIR, models_root / "vae"),
            ("controlnet", CONTROLNET_DIR, models_root / "controlnet"),
        )
    )

    def refresh_catalog(endpoint: str | None) -> None:
        if kind == "forge" and endpoint:
            try:
                req = urllib.request.Request(f"http://127.0.0.1:{port}/sdapi/v1/{endpoint}", data=b"{}", method="POST")
                with urllib.request.urlopen(req, timeout=10):
                    pass
            except (OSError, HTTPException) as exc:
                log(f"Forge {endpoint} failed: {exc}")
        discovered = discover_local_models(kind, port)
        if any(discovered.values()):
            state.set(remote_models=discovered)

    existing = 0
    synced = 0
    failures = 0
    for key, cache_dir, engine_dir in folder_map:
        if shutdown_event.is_set():
            break
        try:
            items = gdrive.list_files(key, include_all=True)
        except (OSError, HTTPException, ValueError, RuntimeError) as exc:
            failures += 1
            log(f"Drive {key} listing skipped: {exc}")
            continue
        if not items:
            continue
        cache_dir.mkdir(parents=True, exist_ok=True)
        engine_dir.mkdir(parents=True, exist_ok=True)
        before = synced
        for item in items:
            if shutdown_event.is_set():
                break
            name = str(item.get("name") or "").strip()
            fid = str(item.get("id") or "").strip()
            if not fid or Path(name).name != name or not re.search(r"\.(?:safetensors|ckpt)$", name, re.I):
                continue
            target_link = engine_dir / name
            if target_link.exists() and not target_link.is_symlink():
                existing += 1
                log(f"Drive {key}/{name} · 引擎目录已有同名文件，保留原文件")
                continue
            cached = cache_dir / name
            if not cached.exists():
                try:
                    gdrive.download_file(fid, cached, state, f"{key}/{name}", folder_name=key, include_all=True)
                except (OSError, HTTPException, ValueError, RuntimeError) as exc:
                    failures += 1
                    log(f"Drive download failed for {key}/{name}: {exc}")
                    continue
            try:
                if not target_link.exists() or target_link.resolve() != cached.resolve():
                    symlink_force(cached, target_link)
                    synced += 1
                    log(f"Linked Drive model into {kind}: {target_link}")
                    if key == "checkpoints":
                        # A large collection may take hours. Expose each base model immediately.
                        refresh_catalog("refresh-checkpoints")
                else:
                    existing += 1
                    log(f"Drive {key}/{name} · 已链接，无需重复下载")
            except OSError as exc:
                failures += 1
                log(f"Failed to link {cached} -> {target_link}: {exc}")
        if synced > before and key != "checkpoints":
            refresh_catalog({"loras": "refresh-loras", "vae": "refresh-vae"}.get(key))

    if shutdown_event.is_set():
        log("Drive 同步已停止")
        return synced
    summary = f"Drive 同步结束 · 已有 {existing} 个 · 新链接 {synced} 个 · {failures} 项失败"
    if not (existing or synced or failures):
        summary = "Drive 模型目录未找到可同步的 .safetensors 或 .ckpt 文件"
    log(f"{summary} ({kind}, {models_root})")
    if failures:
        state.set(drive_progress=f"{summary}，请检查连接器终端")
    return synced


def run_cmd(cmd: list[str], cwd: Path | None = None, env: dict[str, str] | None = None) -> None:
    log("Running: " + " ".join(cmd))
    subprocess.check_call(cmd, cwd=str(cwd) if cwd else None, env=env)


def symlink_force(src: Path, dst: Path) -> None:
    dst.parent.mkdir(parents=True, exist_ok=True)
    if dst.is_symlink() or dst.exists():
        dst.unlink()
    os.symlink(src, dst)


def wait_http_ready(url: str, timeout_sec: int, proc: subprocess.Popen[Any]) -> None:
    deadline = time.time() + timeout_sec
    while time.time() < deadline:
        if proc.poll() is not None:
            raise RuntimeError(f"渲染引擎进程异常退出（exit code {proc.returncode}）")
        try:
            with urllib.request.urlopen(url, timeout=3) as resp:
                if resp.status == 200:
                    return
        except (OSError, HTTPException):
            time.sleep(2)
            continue
        time.sleep(2)
    raise RuntimeError(f"等待渲染引擎就绪超时（{timeout_sec}s）")


def engine_env(slot: int) -> dict[str, str]:
    env = os.environ.copy()
    for key in ("WEB_CENJ_WORKER_TOKEN", "SD_WORKER_SECRET"):
        env.pop(key, None)
    env["CUDA_VISIBLE_DEVICES"] = str(slot)
    return env


def wait_engine(url: str, timeout_sec: int, proc: subprocess.Popen[Any]) -> None:
    try:
        wait_http_ready(url, timeout_sec, proc)
    except Exception:
        if proc.poll() is None:
            proc.kill()
        raise


def ensure_aiohttp() -> None:
    try:
        import aiohttp  # noqa: F401
    except ImportError:
        run_cmd([sys.executable, "-m", "pip", "install", "-q", "--prefer-binary", "aiohttp"])


def ensure_forge_python(state: WorkerState) -> str:
    """在 Python 3.12+ 镜像上为 SD WebUI Forge 准备 Python 3.10 独立环境以兼容 CLIP/Gradio。"""
    if sys.version_info < (3, 12):
        return sys.executable

    venv_dir = WORK_DIR / "forge-venv"
    venv_py = venv_dir / "bin" / "python"
    ready_flag = venv_dir / ".forge_py310_ready"
    if venv_py.exists() and ready_flag.exists():
        return str(venv_py)

    state.set(status_message="检测到 Python 3.12+，正在为 SD Forge 准备 Python 3.10 兼容环境…")
    run_cmd([sys.executable, "-m", "pip", "install", "-q", "--prefer-binary", "uv"])
    uv_cmd = [sys.executable, "-m", "uv"]
    run_cmd([*uv_cmd, "venv", "--python", "3.10", "--seed", str(venv_dir)])

    state.set(status_message="正在为 SD Forge Python 3.10 环境安装 CUDA PyTorch 与 CLIP…")
    run_cmd(
        [
            *uv_cmd,
            "pip",
            "install",
            "--python",
            str(venv_py),
            "setuptools<70",
            "wheel",
            "joblib",
            "packaging",
        ]
    )
    run_cmd(
        [
            *uv_cmd,
            "pip",
            "install",
            "--python",
            str(venv_py),
            "--index-url",
            "https://download.pytorch.org/whl/cu121",
            "torch==2.3.1",
            "torchvision==0.18.1",
        ]
    )
    run_cmd(
        [
            *uv_cmd,
            "pip",
            "install",
            "--python",
            str(venv_py),
            "--no-build-isolation",
            "https://github.com/openai/CLIP/archive/d50d76daa670286dd6cacf3bcd80b5e4823fc8e1.zip",
        ]
    )
    ready_flag.write_text("ok", encoding="utf-8")
    log(f"SD WebUI Forge Python 3.10 venv ready: {venv_py}")
    return str(venv_py)


def start_comfyui(
    model_path: Path,
    loras: list[Path],
    vaes: list[Path],
    state: WorkerState,
    slot: int = 0,
    controlnets: list[Path] | None = None,
    device: int | None = None,
) -> subprocess.Popen[Any]:
    if not (COMFY_DIR / "main.py").exists():
        state.set(status_message="正在拉取 ComfyUI 引擎…")
        run_cmd(
            [
                "git",
                "clone",
                "--depth",
                "1",
                "https://github.com/comfyanonymous/ComfyUI.git",
                str(COMFY_DIR),
            ]
        )

    req_file = COMFY_DIR / "requirements.txt"
    if (slot == 0 or device is not None) and req_file.exists():
        state.set(status_message="正在安装 ComfyUI 轻量依赖（复用镜像 CUDA PyTorch）…")
        filtered_lines = []
        skip_prefixes = ("torch", "torchvision", "torchaudio", "xformers")
        for raw_line in req_file.read_text(encoding="utf-8").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#"):
                continue
            pkg = re.split(r"[<>=!~\[;\s]", line, maxsplit=1)[0].lower()
            if pkg in skip_prefixes:
                continue
            filtered_lines.append(line)
        filtered_req = WORK_DIR / "comfy_req_filtered.txt"
        filtered_req.write_text("\n".join(filtered_lines) + "\n", encoding="utf-8")
        run_cmd([sys.executable, "-m", "pip", "install", "-q", "--prefer-binary", "-r", str(filtered_req)])

    for sub in (f"output-{slot}", f"temp-{slot}", f"user-{slot}"):
        (WORK_DIR / sub).mkdir(parents=True, exist_ok=True)

    symlink_force(model_path, COMFY_DIR / "models" / "checkpoints" / model_path.name)
    for p in loras:
        symlink_force(p, COMFY_DIR / "models" / "loras" / p.name)
    for p in vaes:
        symlink_force(p, COMFY_DIR / "models" / "vae" / p.name)
    for p in controlnets or []:
        symlink_force(p, COMFY_DIR / "models" / "controlnet" / p.name)

    port = pick_free_local_port(COMFY_PORT + slot)
    state.set(status_message="正在启动 ComfyUI 并初始化显卡…")
    proc = subprocess.Popen(
        [
            sys.executable,
            "main.py",
            "--listen",
            "127.0.0.1",
            "--port",
            str(port),
            "--output-directory",
            str(WORK_DIR / f"output-{slot}"),
            "--temp-directory",
            str(WORK_DIR / f"temp-{slot}"),
            "--user-directory",
            str(WORK_DIR / f"user-{slot}"),
            "--database-url",
            f"sqlite:///{WORK_DIR}/user-{slot}/comfy.db",
            "--disable-auto-launch",
            "--fp32-vae",
        ],
        cwd=str(COMFY_DIR),
        env=engine_env(slot if device is None else device),
    )
    wait_engine(f"http://127.0.0.1:{port}/system_stats", timeout_sec=240, proc=proc)
    ACTIVE_PORTS[slot] = port
    log(f"ComfyUI ready on GPU {slot}, port {port}")
    return proc


def start_forge(
    model_path: Path,
    loras: list[Path],
    vaes: list[Path],
    state: WorkerState,
    slot: int = 0,
    controlnets: list[Path] | None = None,
    device: int | None = None,
) -> subprocess.Popen[Any]:
    if not (FORGE_DIR / "launch.py").exists():
        state.set(status_message="正在拉取 Stable Diffusion WebUI Forge 引擎…")
        run_cmd(
            [
                "git",
                "clone",
                "--depth",
                "1",
                "https://github.com/lllyasviel/stable-diffusion-webui-forge.git",
                str(FORGE_DIR),
            ]
        )

    forge_py = ensure_forge_python(state)
    symlink_force(model_path, FORGE_DIR / "models" / "Stable-diffusion" / model_path.name)
    for p in loras:
        symlink_force(p, FORGE_DIR / "models" / "Lora" / p.name)
    for p in vaes:
        symlink_force(p, FORGE_DIR / "models" / "VAE" / p.name)
    for p in controlnets or []:
        symlink_force(p, FORGE_DIR / "models" / "ControlNet" / p.name)

    port = pick_free_local_port(FORGE_PORT + slot)
    state.set(status_message="正在启动 SD WebUI Forge（首次冷启动约 2–4 分钟）…")
    env = engine_env(slot if device is None else device)
    env["PIP_NO_BUILD_ISOLATION"] = "1"
    skip_install = " --skip-install" if slot > 0 and device is None else ""
    env["COMMANDLINE_ARGS"] = (
        f"--port {port} --api --no-gradio-queue --vae-in-fp32 --skip-torch-cuda-test --skip-python-version-check "
        f"--data-dir {WORK_DIR}/forge-{slot} --models-dir {FORGE_DIR}/models "
        f"--skip-version-check --no-download-sd-model{skip_install}"
    )
    proc = subprocess.Popen(
        [forge_py, "launch.py"],
        cwd=str(FORGE_DIR),
        env=env,
    )
    wait_engine(f"http://127.0.0.1:{port}/sdapi/v1/sd-models", timeout_sec=600, proc=proc)
    ACTIVE_PORTS[slot] = port
    log(f"Forge ready on GPU {slot}, port {port}")
    return proc


def build_comfy_txt2img_workflow(job: dict[str, Any], ckpt_name: str, actual_seed: int) -> dict[str, Any]:
    steps = int(job.get("steps") or 4)
    cfg = float(job.get("cfg") if job.get("cfg") is not None else 1.0)
    width = int(job.get("width") or 768)
    height = int(job.get("height") or 768)
    sampler = str(job.get("sampler") or "euler_ancestral")
    scheduler = "sgm_uniform" if steps <= 8 else "karras"

    return {
        "4": {
            "class_type": "CheckpointLoaderSimple",
            "inputs": {"ckpt_name": ckpt_name},
        },
        "5": {
            "class_type": "EmptyLatentImage",
            "inputs": {"width": width, "height": height, "batch_size": 1},
        },
        "6": {
            "class_type": "CLIPTextEncode",
            "inputs": {"text": str(job.get("prompt") or ""), "clip": ["4", 1]},
        },
        "7": {
            "class_type": "CLIPTextEncode",
            "inputs": {"text": str(job.get("negative_prompt") or ""), "clip": ["4", 1]},
        },
        "3": {
            "class_type": "KSampler",
            "inputs": {
                "seed": actual_seed,
                "steps": steps,
                "cfg": cfg,
                "sampler_name": sampler,
                "scheduler": scheduler,
                "denoise": 1.0,
                "model": ["4", 0],
                "positive": ["6", 0],
                "negative": ["7", 0],
                "latent_image": ["5", 0],
            },
        },
        "8": {
            "class_type": "VAEDecode",
            "inputs": {"samples": ["3", 0], "vae": ["4", 2]},
        },
        "9": {
            "class_type": "SaveImage",
            "inputs": {"filename_prefix": "web_cenj", "images": ["8", 0]},
        },
    }


def _decode_data_url(data_url: str) -> tuple[bytes, str, str]:
    """Decode a data:image/...;base64,... URL into (bytes, mime, ext)."""
    m = re.match(r"^data:(image/(png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$", (data_url or "").strip())
    if not m:
        raise RuntimeError("输入图片格式无效")
    mime, subtype, b64 = m.group(1), m.group(2), m.group(3)
    ext = "jpg" if subtype == "jpeg" else subtype
    return base64.b64decode(b64), mime, ext


def _upload_comfy_image(base: str, img_bytes: bytes, mime: str, filename: str) -> str:
    boundary = f"web_cenj_{random.randint(100000, 999999)}_{int(time.time())}"
    body = (
        (
            f"--{boundary}\r\n"
            f'Content-Disposition: form-data; name="image"; filename="{filename}"\r\n'
            f"Content-Type: {mime}\r\n\r\n"
        ).encode()
        + img_bytes
        + (
            f"\r\n--{boundary}\r\n"
            f'Content-Disposition: form-data; name="overwrite"\r\n\r\ntrue\r\n'
            f"--{boundary}--\r\n"
        ).encode()
    )
    req = urllib.request.Request(
        f"{base}/upload/image",
        data=body,
        method="POST",
        headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        res = json.loads(resp.read().decode("utf-8"))
    uploaded_name = str(res.get("name") or "").strip()
    if not uploaded_name:
        raise RuntimeError(f"ComfyUI 上传参考图失败: {res}")
    return uploaded_name


def execute_comfy_job(
    job: dict[str, Any],
    ckpt_name: str,
    api: ApiClient,
) -> tuple[bytes, str, int, int, int]:
    raw_seed = int(job.get("seed") if job.get("seed") is not None else -1)
    actual_seed = raw_seed if raw_seed >= 0 else random.randint(1, 2_147_483_647)
    base = f"http://127.0.0.1:{get_engine_port('comfyui', api.slot)}"
    selected_ckpt = str(job.get("checkpoint") or "").strip() or ckpt_name

    if job.get("mode") == "workflow" and job.get("workflow_json"):
        workflow_raw = str(job["workflow_json"]).replace("__MODEL__", selected_ckpt)
        workflow = json.loads(workflow_raw)
    else:
        workflow = build_comfy_txt2img_workflow(job, selected_ckpt, actual_seed)

    if job.get("mode") != "workflow":
        if job.get("lora"):
            workflow["10"] = {
                "class_type": "LoraLoader",
                "inputs": {
                    "model": ["4", 0],
                    "clip": ["4", 1],
                    "lora_name": job["lora"],
                    "strength_model": 1.0,
                    "strength_clip": 1.0,
                },
            }
            workflow["3"]["inputs"]["model"] = ["10", 0]
            for node in ("6", "7"):
                workflow[node]["inputs"]["clip"] = ["10", 1]

        if job.get("mode") == "img2img" and job.get("init_image_data"):
            img_bytes, mime, ext = _decode_data_url(str(job["init_image_data"]))
            uploaded = _upload_comfy_image(base, img_bytes, mime, f"{job['id']}_init.{ext}")
            workflow["11"] = {
                "class_type": "LoadImage",
                "inputs": {"image": uploaded},
            }
            workflow["12"] = {
                "class_type": "VAEEncode",
                "inputs": {"pixels": ["11", 0], "vae": ["4", 2]},
            }
            workflow["3"]["inputs"]["latent_image"] = ["12", 0]
            denoise = float(job.get("denoise") if job.get("denoise") is not None else 0.7)
            workflow["3"]["inputs"]["denoise"] = max(0.05, min(1.0, denoise))

        if job.get("controlnet_model") and job.get("control_image_data"):
            c_bytes, c_mime, c_ext = _decode_data_url(str(job["control_image_data"]))
            c_uploaded = _upload_comfy_image(base, c_bytes, c_mime, f"{job['id']}_ctrl.{c_ext}")
            weight = float(job.get("controlnet_weight") if job.get("controlnet_weight") is not None else 0.8)
            workflow["13"] = {
                "class_type": "LoadImage",
                "inputs": {"image": c_uploaded},
            }
            workflow["14"] = {
                "class_type": "ControlNetLoader",
                "inputs": {"control_net_name": str(job["controlnet_model"])},
            }
            workflow["15"] = {
                "class_type": "ControlNetApplyAdvanced",
                "inputs": {
                    "positive": workflow["3"]["inputs"]["positive"],
                    "negative": workflow["3"]["inputs"]["negative"],
                    "control_net": ["14", 0],
                    "image": ["13", 0],
                    "strength": max(0.0, min(2.0, weight)),
                    "start_percent": 0.0,
                    "end_percent": 1.0,
                },
            }
            workflow["3"]["inputs"]["positive"] = ["15", 0]
            workflow["3"]["inputs"]["negative"] = ["15", 1]

    for node in workflow.values():
        if node.get("class_type") == "SaveImage":
            node["inputs"]["filename_prefix"] = "_studio_queue/web_cenj"
    req_data = json.dumps({"prompt": workflow, "client_id": "web-cenj-agent"}).encode("utf-8")
    req = urllib.request.Request(
        f"{base}/prompt",
        data=req_data,
        method="POST",
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        queued = json.loads(resp.read().decode("utf-8"))

    prompt_id = queued.get("prompt_id")
    if not prompt_id:
        raise RuntimeError(f"ComfyUI 拒绝提交工作流: {queued}")

    api.post_sd(
        {
            "action": "worker_progress",
            "job_id": job["id"],
            "progress": 20,
            "progress_text": "ComfyUI 正在采样推理…",
        }
    )

    deadline = time.time() + 300
    tick = 0
    while time.time() < deadline:
        with urllib.request.urlopen(f"{base}/history/{prompt_id}", timeout=15) as resp:
            hist = json.loads(resp.read().decode("utf-8"))
        if prompt_id in hist:
            entry = hist[prompt_id]
            status_obj = entry.get("status", {})
            if status_obj.get("status_str") == "error":
                raise RuntimeError(f"ComfyUI 执行出错: {status_obj.get('messages')}")
            outputs = entry.get("outputs", {})
            for node_out in outputs.values():
                images = node_out.get("images") or []
                if images:
                    img = images[0]
                    qs = urllib.parse.urlencode(
                        {
                            "filename": img.get("filename", ""),
                            "subfolder": img.get("subfolder", ""),
                            "type": img.get("type", "output"),
                        }
                    )
                    with urllib.request.urlopen(f"{base}/view?{qs}", timeout=30) as img_resp:
                        img_bytes = img_resp.read()
                        mime = img_resp.headers.get("Content-Type", "image/png").split(";")[0]
                    return (
                        img_bytes,
                        mime,
                        int(job.get("width") or 768),
                        int(job.get("height") or 768),
                        actual_seed,
                    )
            raise RuntimeError("ComfyUI 工作流未输出任何图片节点（请确认包含 SaveImage 节点）")
        tick += 1
        est = min(92, 22 + tick * 6)
        try:
            api.post_sd(
                {
                    "action": "worker_progress",
                    "job_id": job["id"],
                    "progress": est,
                    "progress_text": "ComfyUI 渲染中…",
                }
            )
        except Cancelled:
            raise
        except (OSError, HTTPException, ValueError) as exc:
            log(f"Progress update unavailable: {exc}")
        time.sleep(1.5)

    interrupt("comfyui", api.slot)
    raise RuntimeError("ComfyUI 渲染超时（>300s）")


def execute_forge_job(
    job: dict[str, Any],
    api: ApiClient,
) -> tuple[bytes, str, int, int, int]:
    if job.get("mode") == "workflow":
        raise RuntimeError("当前运行引擎为 SD WebUI Forge，请切换为 ComfyUI 后再运行工作流 JSON")

    base = f"http://127.0.0.1:{get_engine_port('forge', api.slot)}"
    steps = int(job.get("steps") or 4)
    cfg = float(job.get("cfg") if job.get("cfg") is not None else 1.0)
    width = int(job.get("width") or 768)
    height = int(job.get("height") or 768)
    raw_seed = int(job.get("seed") if job.get("seed") is not None else -1)
    actual_seed = raw_seed if raw_seed >= 0 else random.randint(1, 2_147_483_647)
    sampler_key = str(job.get("sampler") or "euler_ancestral")
    sampler_name = FORGE_SAMPLER_MAP.get(sampler_key, "Euler a")

    stop_poll = threading.Event()

    def poll_progress() -> None:
        while not stop_poll.is_set():
            try:
                with urllib.request.urlopen(
                    f"{base}/sdapi/v1/progress?skip_current_image=true", timeout=5
                ) as r:
                    p = json.loads(r.read().decode("utf-8"))
                pct = int(float(p.get("progress") or 0) * 95)
                st = p.get("state") or {}
                step = st.get("sampling_step")
                total_steps = st.get("sampling_steps")
                text = f"Step {step}/{total_steps}" if total_steps else "Forge 渲染中…"
                api.post_sd(
                    {
                        "action": "worker_progress",
                        "job_id": job["id"],
                        "progress": max(10, min(95, pct)),
                        "progress_text": text,
                    }
                )
            except Cancelled:
                interrupt("forge", api.slot)
                return
            except (OSError, HTTPException, ValueError) as exc:
                log(f"Progress update unavailable: {exc}")
            stop_poll.wait(1.5)

    poller = threading.Thread(target=poll_progress, daemon=True)
    poller.start()
    try:
        is_img2img = job.get("mode") == "img2img" and bool(job.get("init_image_data"))
        payload: dict[str, Any] = {
            "prompt": str(job.get("prompt") or ""),
            "negative_prompt": str(job.get("negative_prompt") or ""),
            "steps": steps,
            "cfg_scale": cfg,
            "width": width,
            "height": height,
            "seed": actual_seed,
            "sampler_name": sampler_name,
            "scheduler": "SGM Uniform" if steps <= 8 else "Karras",
            "batch_size": 1,
            "save_images": False,
        }
        selected_ckpt = str(job.get("checkpoint") or "").strip()
        if selected_ckpt:
            payload["override_settings"] = {"sd_model_checkpoint": selected_ckpt}
            payload["override_settings_restore_afterwards"] = True
        if job.get("lora"):
            payload["prompt"] += f" <lora:{Path(job['lora']).stem}:1>"
        if is_img2img:
            img_bytes, _mime, _ext = _decode_data_url(str(job["init_image_data"]))
            payload["init_images"] = [base64.b64encode(img_bytes).decode("ascii")]
            denoise = float(job.get("denoise") if job.get("denoise") is not None else 0.7)
            payload["denoising_strength"] = max(0.05, min(1.0, denoise))
        if job.get("controlnet_model") and job.get("control_image_data"):
            c_bytes, _c_mime, _c_ext = _decode_data_url(str(job["control_image_data"]))
            weight = float(job.get("controlnet_weight") if job.get("controlnet_weight") is not None else 0.8)
            payload["alwayson_scripts"] = {
                "controlnet": {
                    "args": [
                        {
                            "enabled": True,
                            "image": base64.b64encode(c_bytes).decode("ascii"),
                            "module": "none",
                            "model": Path(str(job["controlnet_model"])).stem,
                            "weight": max(0.0, min(2.0, weight)),
                            "guidance_start": 0.0,
                            "guidance_end": 1.0,
                        }
                    ]
                }
            }
        endpoint = "img2img" if is_img2img else "txt2img"
        req = urllib.request.Request(
            f"{base}/sdapi/v1/{endpoint}",
            data=json.dumps(payload).encode("utf-8"),
            method="POST",
            headers={"Content-Type": "application/json"},
        )
        with urllib.request.urlopen(req, timeout=300) as resp:
            result = json.loads(resp.read().decode("utf-8"))
    finally:
        stop_poll.set()
        poller.join(timeout=2)

    images = result.get("images") or []
    if not images:
        raise RuntimeError("SD WebUI Forge 未返回图片")
    img_bytes = base64.b64decode(images[0])
    try:
        info = json.loads(result.get("info") or "{}")
        if isinstance(info.get("seed"), int):
            actual_seed = info["seed"]
    except (TypeError, ValueError, AttributeError) as exc:
        log(f"Using requested seed: {exc}")
    return (img_bytes, "image/png", width, height, actual_seed)


def send_heartbeat(api: ApiClient, state: WorkerState) -> dict[str, Any] | None:
    snap = state.snapshot()
    gpu_name, vram_used, vram_total = query_gpu_info()
    try:
        payload: dict[str, Any] = {
            "action": "worker_heartbeat",
            "status": snap["status"],
            "active_engine": snap["active_engine"],
            "gpu_count": snap["gpu_count"],
            "gpu_name": gpu_name,
            "vram_used_mb": vram_used,
            "vram_total_mb": vram_total,
            "loaded_model": snap["loaded_model"],
            "tunnel_url": snap["tunnel_url"],
            "secondary_url": snap["secondary_url"],
            "status_message": snap["status_message"],
            "current_job_id": snap["current_job_id"],
        }
        if snap["remote_models"]:
            payload["remote_models"] = snap["remote_models"]
        resp = api.post_sd(payload, timeout=20)
        if resp.get("status") == "ok":
            cfg = resp.get("config") or {}
            state.set(
                config=cfg,
                model_spec=resp.get("model") or {},
                stop_requested=bool(resp.get("stop_requested")),
                tunnel_requested=bool(resp.get("tunnel_requested")),
                idle_timeout_min=int(cfg.get("idle_timeout_min") or 15),
                idle_action=str(cfg.get("idle_action") or "keep"),
            )
            return resp
    except urllib.error.HTTPError as exc:
        detail = ""
        try:
            err_raw = exc.read().decode("utf-8", errors="ignore").strip()
            if err_raw:
                err_obj = json.loads(err_raw)
                detail = str(err_obj.get("message") or "").strip()
        except Exception:  # noqa: BLE001 - best-effort error body decoding
            detail = ""
        log(f"Heartbeat error: {exc}" + (f" ({detail})" if detail else ""))
        if exc.code == 401:
            state.set(stop_requested=True)
    except (OSError, HTTPException, ValueError, RuntimeError) as exc:
        log(f"Heartbeat error: {exc}")
    return None


def gpu_count(config: dict) -> int:
    try:
        lines = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=index", "--format=csv,noheader"], text=True, timeout=5
        ).splitlines()
        return max(1, min(2, int(config.get("max_gpus", 2)), len(lines)))
    except (OSError, subprocess.SubprocessError, ValueError):
        return 1


def interrupt(engine: str, slot: int) -> None:
    port = get_engine_port(engine, slot)
    path = "/sdapi/v1/interrupt" if engine == "forge" else "/interrupt"
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}{path}", data=b"{}", timeout=5):
            pass
    except (OSError, HTTPException) as exc:
        log(f"Interrupt failed: {exc}")


def render(engine: str, model: Path, api: ApiClient, job: dict) -> None:
    start = time.monotonic()
    model_name = str(job.get("checkpoint") or "").strip() or model.name
    try:
        if engine == "forge":
            result = execute_forge_job(job, api)
        else:
            result = execute_comfy_job(job, model.name, api)
        check_image(result[0])
        duration = int((time.monotonic() - start) * 1000)
        for attempt in range(3):
            try:
                api.upload_image(job["id"], *result, model_name, duration)
                break
            except urllib.error.HTTPError as exc:
                if exc.code in (404, 409):
                    return
                if exc.code < 500 or attempt == 2:
                    raise
            except (OSError, TimeoutError):
                if attempt == 2:
                    raise
            time.sleep(2**attempt)
    except Cancelled:
        interrupt(engine, api.slot)
    except Exception as exc:  # noqa: BLE001 - isolate failures between GPU jobs
        log(f"GPU {api.slot} job failed: {exc}")
        try:
            api.post_sd({"action": "worker_fail", "job_id": job["id"], "error_message": str(exc)[:480]})
        except (OSError, HTTPException, ValueError) as err:
            log(f"Failed to report job status: {err}")


def check_image(data: bytes) -> None:
    from io import BytesIO

    from PIL import Image

    with Image.open(BytesIO(data)) as image:
        if all(high == 0 for _, high in image.convert("RGB").getextrema()):
            raise ValueError("引擎返回纯黑图，请检查模型与 VAE 是否匹配，或切换模型重试")


def safe_setting(engine: str, name: str) -> bool:
    if engine == "forge":
        return name in ("config.json", "ui-config.json")
    path = Path(name)
    return name == "comfy.settings.json" or (
        name.startswith("workflows/")
        and name.endswith(".json")
        and ".." not in path.parts
        and "\\" not in name
        and len(name) < 512
    )


def clean_settings(value):
    if isinstance(value, dict):
        return {
            k: clean_settings(v)
            for k, v in value.items()
            if not re.search(r"token|secret|password|api[-_ ]?key|credential|authorization", k, re.IGNORECASE)
        }
    if isinstance(value, list):
        return [clean_settings(v) for v in value]
    return value


class NativeBackup:
    """Sync only saved UI JSON and final images, never input files or the engine tree."""

    def __init__(self, api: ApiClient, engine: str, slot: int):
        self.api, self.engine = api, engine
        self.root = WORK_DIR / (f"forge-{slot}" if engine == "forge" else f"user-{slot}/default")
        self.images = self.root / "outputs" if engine == "forge" else WORK_DIR / f"output-{slot}"
        self.uploaded = {}
        self.previous = None

    def request(self, operation, **kwargs):
        return self.api.post_sd(
            dict(action="worker_native", engine=self.engine, operation=operation, **kwargs), timeout=45
        )

    def restore(self):
        try:
            files = self.request("load").get("settings") or {}
            for name, value in files.items():
                if safe_setting(self.engine, name) and isinstance(value, dict):
                    path = self.root / name
                    if path.is_symlink() or not path.resolve().is_relative_to(self.root.resolve()):
                        continue
                    path.parent.mkdir(parents=True, exist_ok=True)
                    path.write_text(json.dumps(value), encoding="utf-8")
            self.previous = files
        except (OSError, HTTPException, ValueError, AttributeError):
            log(f"{self.engine} 原生设置恢复失败，本次禁用设置回写以保护原备份")

    def save_settings(self):
        if self.previous is None:
            return
        files = {}
        if self.root.is_symlink() or not self.root.is_dir():
            return
        candidates = [self.root / name for name in ("config.json", "ui-config.json", "comfy.settings.json")]
        candidates.extend((self.root / "workflows").rglob("*.json"))
        total = 0
        for path in candidates:
            name = path.relative_to(self.root).as_posix()
            if not safe_setting(self.engine, name) or not path.is_file() or path.is_symlink():
                continue
            if not path.resolve().is_relative_to(self.root.resolve()):
                continue
            total += path.stat().st_size
            if total > 4194304:
                raise ValueError("settings too large")
            value = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(value, dict):
                files[name] = value if name.startswith("workflows/") else clean_settings(value)
        if files != self.previous:
            self.request("save", settings=files)
            self.previous = files

    def sync(self, final=False):

        try:
            self.save_settings()
        except (OSError, HTTPException, ValueError):
            log(f"{self.engine} 设置同步失败，将重试")
        for path in self.images.rglob("*"):
            ext = path.suffix.lower().lstrip(".")
            if ext not in ("png", "jpg", "jpeg", "webp") or path.is_symlink() or not path.is_file():
                continue
            if not path.resolve().is_relative_to(self.images.resolve()) or self.images.is_symlink():
                continue
            if path.relative_to(self.images).parts[0] in ("init-images", "_studio_queue"):
                continue
            try:
                stat = path.stat()
                if self.uploaded.get(path) == stat.st_mtime_ns or (
                    not final and time.time() - stat.st_mtime < 3
                ):
                    continue
                if stat.st_size > 12 * 1024 * 1024:
                    log("原生图片超过 12 MiB，跳过")
                else:
                    data = path.read_bytes()
                    try:
                        check_image(data)
                    except ValueError:
                        log("跳过纯黑原生图片")
                    else:
                        name = hashlib.sha256(data).hexdigest() + "." + ("jpg" if ext == "jpeg" else ext)
                        self.request("image", name=name, data=base64.b64encode(data).decode("ascii"))
                self.uploaded[path] = stat.st_mtime_ns
            except (OSError, HTTPException, ValueError):
                log(f"{self.engine} 图片同步失败，将重试")


def engine_plan(cfg: dict, count: int) -> list[tuple[str, int]]:
    primary = "forge" if cfg.get("engine") == "forge" else "comfyui"
    if cfg.get("split_engines") and count == 2:
        pair = [("forge", 0), ("comfyui", 1)]
        return pair if primary == "forge" else pair[::-1]
    return [(primary, slot) for slot in range(count)]


def main() -> None:
    WORK_DIR.mkdir(parents=True, exist_ok=True)
    site_url = os.environ.get("WEB_CENJ_SITE_URL", "https://web-cenj.pages.dev").strip()
    token = resolve_worker_token()
    if not token:
        raise SystemExit(
            "Missing WEB_CENJ_WORKER_TOKEN / SD_WORKER_SECRET. "
            "Mint an agent launch command from Web-Cenj Studio settings."
        )

    ACTIVE_PORTS.clear()
    api = ApiClient(site_url, token)
    gdrive = GDriveClient(api)
    state = WorkerState()
    tunnels = [NativeConnection(api, state, "tunnel_url"), NativeConnection(api, state, "secondary_url")]
    backups = []
    backup_thread = None
    processes: list[Any] = []
    shutdown_event = threading.Event()

    def handle_signal(_sig: int, _frame: Any) -> None:
        shutdown_event.set()

    signal.signal(signal.SIGTERM, handle_signal)
    signal.signal(signal.SIGINT, handle_signal)

    # 1. 首次心跳拉取最新配置
    log(f"Connecting to {site_url} (work_dir={WORK_DIR}) ...")
    init_resp = send_heartbeat(api, state)
    if not init_resp:
        raise SystemExit("Unable to reach Web-Cenj /api/sd or invalid worker token.")
    if init_resp.get("stop_requested"):
        log("Stop requested before startup; exiting cleanly.")
        return

    cfg = init_resp.get("config") or {}
    engine = "forge" if cfg.get("engine") == "forge" else "comfyui"
    model_spec = init_resp.get("model") or {}
    state.set(
        config=cfg,
        active_engine=engine,
        status_message=f"正在检测或准备 {engine.upper()} 引擎…",
    )

    # 2. 后台持续心跳线程
    def heartbeat_loop() -> None:
        while not shutdown_event.is_set():
            send_heartbeat(api, state)
            shutdown_event.wait(12)

    hb_thread = threading.Thread(target=heartbeat_loop, daemon=True)
    hb_thread.start()

    try:
        plan = engine_plan(cfg, gpu_count(cfg))
        split = len(plan) == 2 and plan[0][0] != plan[1][0]
        detected_ports: dict[int, int | None] = {
            slot: detect_running_engine(kind, slot) for slot, (kind, _dev) in enumerate(plan)
        }
        any_spawn_needed = any(port is None for port in detected_ports.values())
        model_path = ensure_checkpoint(
            model_spec, gdrive, state, allow_empty=not any_spawn_needed
        )
        loras, vaes, controlnets = (
            sync_gdrive_aux_models(gdrive, state) if any_spawn_needed else ([], [], [])
        )

        attached_count = 0
        for slot, (kind, device) in enumerate(plan):
            if shutdown_event.is_set() or state.snapshot()["stop_requested"]:
                return
            existing_port = detected_ports.get(slot)
            if existing_port is not None:
                ACTIVE_PORTS[slot] = existing_port
                log(f"Attached to running {kind.upper()} on 127.0.0.1:{existing_port} (slot {slot})")
                processes.append(AttachedProcess(kind, existing_port))
                attached_count += 1
                continue

            start = start_forge if kind == "forge" else start_comfyui
            try:
                (WORK_DIR / f"user-{slot}").mkdir(exist_ok=True)
                backup = None
                if (slot == 0 or split) and cfg.get("use_gdrive") and gdrive.refresh():
                    backup = NativeBackup(api, kind, slot)
                    backup.restore()
                processes.append(
                    start(model_path, loras, vaes, state, slot, controlnets, device if split else None)
                )
                if backup:
                    backups.append(backup)
            except Exception as exc:
                if not processes:
                    raise
                log(f"Second GPU unavailable, continuing on one card: {exc}")
                break

        split = split and len(processes) == 2

        primary_port = get_engine_port(plan[0][0], 0)
        discovered = discover_local_models(plan[0][0], primary_port)
        log(f"{plan[0][0].upper()} 已识别 {len(discovered['checkpoints'])} 个底模")
        loaded_name = (
            discovered["checkpoints"][0]
            if attached_count > 0 and discovered.get("checkpoints")
            else model_path.name
        )
        state.set(remote_models=discovered, loaded_model=loaded_name)

        def sync_loop():
            while not shutdown_event.wait(15):
                for backup in backups:
                    backup.sync()

        if backups:
            backup_thread = threading.Thread(target=sync_loop, daemon=True)
            backup_thread.start()

        label = (
            "Forge · GPU 0 / ComfyUI · GPU 1"
            if split
            else f"{'已接管 ' if attached_count else ''}{len(processes)} 路 GPU"
        )
        state.set(
            status="ready",
            loaded_model=loaded_name,
            gpu_count=len(processes),
            status_message=f"{label} 已就绪",
        )
        send_heartbeat(api, state)
        if cfg.get("use_gdrive"):
            threading.Thread(
                target=sync_gdrive_models_to_engine,
                args=(gdrive, plan[0][0], primary_port, state, shutdown_event),
                daemon=True,
            ).start()
        last_activity = time.monotonic()
        tunnel_idle_closed = False
        tasks = {}
        with ThreadPoolExecutor(max_workers=len(processes)) as executor:
            while not shutdown_event.is_set():
                snap = state.snapshot()
                for slot, (task, _) in list(tasks.items()):
                    if task.done():
                        task.result()
                        tasks.pop(slot)
                        last_activity = time.monotonic()
                        tunnel_idle_closed = False
                if snap["stop_requested"] and not tasks:
                    break
                if split and processes[1].poll() is not None:
                    tunnels[1].stop()
                    processes.pop()
                    split = False
                    label = "副引擎已退出，保留主引擎"
                    state.set(gpu_count=1)
                if any(proc.poll() is not None for proc in processes):
                    raise RuntimeError("推理引擎意外退出")
                # With two GPUs, drain card 0 before handing it to the native UI.
                reserved = bool(snap["tunnel_requested"]) and len(processes) > 1 and not split
                tunnel_enabled = (
                    bool(snap["tunnel_requested"])
                    and not snap["stop_requested"]
                    and not tunnel_idle_closed
                )
                for index in range(2 if split else 1):
                    port = get_engine_port(plan[index][0], index)
                    tunnels[index].sync(
                        tunnel_enabled and (not reserved or 0 not in tasks),
                        plan[index][0],
                        port,
                        state.config.get("relay_mode", "auto"),
                    )
                for slot in range(len(processes)):
                    if (
                        (split and slot == 1)
                        or slot in tasks
                        or snap["stop_requested"]
                        or (reserved and slot == 0)
                    ):
                        continue
                    try:
                        claim = api.post_sd({"action": "worker_claim", "slot": slot}, timeout=15)
                    except urllib.error.HTTPError as exc:
                        if exc.code == 401:
                            shutdown_event.set()
                            break
                        log(f"GPU {slot} claim failed: {exc}")
                        continue
                    except (OSError, HTTPException, ValueError, RuntimeError) as exc:
                        log(f"GPU {slot} connection failed: {exc}")
                        continue
                    if claim.get("stop_requested"):
                        state.set(stop_requested=True)
                        break
                    job = claim.get("job")
                    if job:
                        client = ApiClient(site_url, token)
                        client.slot, client.lease = slot, job["lease"]
                        future = executor.submit(render, engine, Path(loaded_name), client, job)
                        tasks[slot] = (future, job["id"])
                timeout = max(30 if snap["tunnel_requested"] else 5, int(snap["idle_timeout_min"])) * 60
                for tunnel in tunnels:
                    if snap["tunnel_requested"]:
                        last_activity = max(last_activity, tunnel.last_activity[0])
                if not tasks:
                    idle_decision = should_handle_idle(
                        snap["idle_action"], time.monotonic() - last_activity, timeout
                    )
                    if idle_decision == "stop":
                        log("Idle timeout reached (idle_action=stop_agent); exiting cleanly.")
                        break
                    if idle_decision == "close_tunnel" and not tunnel_idle_closed:
                        log("Idle timeout reached (idle_action=close_tunnel); closing native tunnels.")
                        for tunnel in tunnels:
                            tunnel.stop()
                        tunnel_idle_closed = True
                state.set(
                    status="busy" if tasks else "ready",
                    current_job_id=next((entry[1] for entry in tasks.values()), ""),
                    status_message=f"{label} · {len(tasks)} 个任务运行中",
                )
                shutdown_event.wait(2)

    except Exception as fatal_err:
        log(f"Fatal worker error: {fatal_err}")
        state.set(status="error", status_message=str(fatal_err)[:220], tunnel_url="")
        send_heartbeat(api, state)
        raise
    finally:
        shutdown_event.set()
        for tunnel in tunnels:
            tunnel.stop()
        if backup_thread:
            backup_thread.join()
            for backup in backups:
                backup.sync(final=True)
        hb_thread.join(timeout=26)
        for proc in processes:
            if getattr(proc, "attached", False):
                continue
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=8)
                except subprocess.TimeoutExpired:
                    proc.kill()
        if state.snapshot()["status"] != "error":
            state.set(
                status="offline",
                current_job_id="",
                tunnel_url="",
                status_message="云端 GPU 连接器已断开（计费实例请在控制台销毁）",
            )
            send_heartbeat(api, state)
            log("Agent exited cleanly.")
        else:
            log("Agent stopped due to fatal error.")


if __name__ == "__main__":
    main()
