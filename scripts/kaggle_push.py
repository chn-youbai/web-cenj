#!/usr/bin/env python3
"""
本地一键推送 Kaggle GPU Worker Script 辅助工具（可选）

用法示例：
  python3 scripts/kaggle_push.py \
    --kaggle-json ~/.kaggle/kaggle.json \
    --site-url https://web-cenj.pages.dev \
    --worker-token "<你的 SD_WORKER_SECRET>" \
    --slug web-cenj-sd-worker

注意：请勿将 kaggle.json 或任何密钥提交到 Git 仓库。
日常使用推荐直接在 Cloudflare Pages 配置 KAGGLE_USERNAME / KAGGLE_KEY 后，从网站「AI 画室」页面一键唤醒。
"""

from __future__ import annotations

import argparse
import base64
import json
import urllib.error
import urllib.request
from pathlib import Path


def build_bootstrap(site_url: str, worker_token: str) -> str:
    clean = site_url.rstrip("/")
    return "\n".join(
        [
            "# Web-Cenj Kaggle GPU Worker Bootstrap (pushed via scripts/kaggle_push.py)",
            "import os, subprocess, sys, urllib.request",
            f"SITE_URL = {json.dumps(clean)}",
            f"TOKEN = {json.dumps(worker_token)}",
            'os.environ["WEB_CENJ_SITE_URL"] = SITE_URL',
            'if TOKEN: os.environ["WEB_CENJ_WORKER_TOKEN"] = TOKEN',
            'req = urllib.request.Request(SITE_URL + "/kaggle/worker.py", headers={"User-Agent": "web-cenj-kaggle-bootstrap/1.0"})',
            "code = urllib.request.urlopen(req, timeout=30).read()",
            'path = "/kaggle/working/web_cenj_sd_worker.py"',
            'open(path, "wb").write(code)',
            "raise SystemExit(subprocess.call([sys.executable, path]))",
            "",
        ]
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="Push Web-Cenj Kaggle GPU Worker script")
    parser.add_argument("--kaggle-json", default="~/.kaggle/kaggle.json", help="Path to kaggle.json")
    parser.add_argument("--site-url", default="https://web-cenj.pages.dev", help="Web-Cenj origin")
    parser.add_argument(
        "--worker-token",
        default="",
        help="Optional SD_WORKER_SECRET (if omitted, worker reads Kaggle Secret SD_WORKER_SECRET)",
    )
    parser.add_argument("--slug", default="web-cenj-sd-worker", help="Kaggle kernel slug")
    parser.add_argument("--datasets", nargs="*", default=[], help="Optional Kaggle dataset slugs")
    args = parser.parse_args()

    creds_path = Path(args.kaggle_json).expanduser()
    creds = json.loads(creds_path.read_text(encoding="utf-8"))
    username = str(creds["username"]).strip()
    key = str(creds["key"]).strip()

    full_slug = args.slug if "/" in args.slug else f"{username}/{args.slug}"
    title = full_slug.split("/", 1)[1]

    payload = {
        "slug": full_slug,
        "newTitle": title,
        "text": build_bootstrap(args.site_url, args.worker_token),
        "language": "python",
        "kernelType": "script",
        "isPrivate": True,
        "enableGpu": True,
        "enableTpu": False,
        "enableInternet": True,
        "datasetDataSources": args.datasets,
        "competitionDataSources": [],
        "kernelDataSources": [],
    }

    auth = base64.b64encode(f"{username}:{key}".encode("utf-8")).decode("ascii")
    req = urllib.request.Request(
        "https://www.kaggle.com/api/v1/kernels/push",
        data=json.dumps(payload).encode("utf-8"),
        method="POST",
        headers={
            "Authorization": f"Basic {auth}",
            "Accept": "application/json",
            "Content-Type": "application/json",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            result = json.loads(resp.read().decode("utf-8"))
            print("Pushed successfully:", json.dumps(result, ensure_ascii=False, indent=2))
    except urllib.error.HTTPError as err:
        print(f"HTTP {err.code}:", err.read().decode("utf-8", errors="replace"))
        raise SystemExit(1) from err


if __name__ == "__main__":
    main()
