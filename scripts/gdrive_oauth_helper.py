#!/usr/bin/env python3
"""
零依赖本地辅助脚本：一键获取 Google Drive OAuth 2.0 Refresh Token

使用步骤：
1. 在 Google Cloud Console (https://console.cloud.google.com/apis/credentials) 开启 Google Drive API，
   创建一个「桌面应用 (Desktop app)」OAuth 2.0 客户端，获得 Client ID 与 Client Secret。
2. 在本机运行：
   python3 scripts/gdrive_oauth_helper.py --client-id "<CLIENT_ID>" --client-secret "<CLIENT_SECRET>"
3. 在浏览器完成授权后，本脚本会自动接收回调并打印 GDRIVE_REFRESH_TOKEN。
4. 将 GDRIVE_CLIENT_ID、GDRIVE_CLIENT_SECRET、GDRIVE_REFRESH_TOKEN 填入 Cloudflare Pages Secrets。
"""

from __future__ import annotations

import argparse
import http.server
import json
import urllib.parse
import urllib.request
import webbrowser

SCOPE = "https://www.googleapis.com/auth/drive"


def main() -> None:
    parser = argparse.ArgumentParser(description="Obtain Google Drive OAuth2 Refresh Token")
    parser.add_argument("--client-id", required=True, help="Google OAuth Client ID")
    parser.add_argument("--client-secret", required=True, help="Google OAuth Client Secret")
    parser.add_argument("--port", type=int, default=8765, help="Local callback port (default 8765)")
    args = parser.parse_args()

    redirect_uri = f"http://127.0.0.1:{args.port}/callback"
    auth_params = urllib.parse.urlencode(
        {
            "client_id": args.client_id,
            "redirect_uri": redirect_uri,
            "response_type": "code",
            "scope": SCOPE,
            "access_type": "offline",
            "prompt": "consent",
        }
    )
    auth_url = f"https://accounts.google.com/o/oauth2/v2/auth?{auth_params}"

    holder: dict[str, str] = {}

    class CallbackHandler(http.server.BaseHTTPRequestHandler):
        def do_GET(self) -> None:  # noqa: N802
            parsed = urllib.parse.urlparse(self.path)
            qs = urllib.parse.parse_qs(parsed.query)
            if "code" in qs:
                holder["code"] = qs["code"][0]
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.end_headers()
                self.wfile.write("<h3>授权成功，请回到终端查看 Refresh Token。</h3>".encode())
            else:
                holder["error"] = qs.get("error", ["unknown"])[0]
                self.send_response(400)
                self.end_headers()

        def log_message(self, _format: str, *_args: object) -> None:
            return

    server = http.server.HTTPServer(("127.0.0.1", args.port), CallbackHandler)
    print("\n请在浏览器打开以下链接完成 Google Drive 授权：\n")
    print(auth_url)
    print("\n等待回调中…")
    try:
        webbrowser.open(auth_url)
    except Exception:
        pass

    server.handle_request()
    server.server_close()

    if "code" not in holder:
        raise SystemExit(f"授权失败: {holder.get('error', '未收到 code')}")

    form = urllib.parse.urlencode(
        {
            "code": holder["code"],
            "client_id": args.client_id,
            "client_secret": args.client_secret,
            "redirect_uri": redirect_uri,
            "grant_type": "authorization_code",
        }
    ).encode("utf-8")
    req = urllib.request.Request(
        "https://oauth2.googleapis.com/token",
        data=form,
        method="POST",
        headers={"Content-Type": "application/x-www-form-urlencoded"},
    )
    with urllib.request.urlopen(req, timeout=20) as resp:
        data = json.loads(resp.read().decode("utf-8"))

    refresh_token = data.get("refresh_token")
    if not refresh_token:
        raise SystemExit(f"未返回 refresh_token，请确认 OAuth 同意屏幕与 prompt=consent：{data}")

    print("\n=== 请将以下 3 个 Secret 填入 Cloudflare Pages ===")
    print(f"GDRIVE_CLIENT_ID={args.client_id}")
    print(f"GDRIVE_CLIENT_SECRET={args.client_secret}")
    print(f"GDRIVE_REFRESH_TOKEN={refresh_token}")


if __name__ == "__main__":
    main()
