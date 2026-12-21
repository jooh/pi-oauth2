"""Run a packed extension with Pi in a disposable terminal and a local TLS issuer."""
import fcntl
import hashlib
import http.server
import json
import os
from pathlib import Path
import pty
import re
import queue
import select
import socket
import ssl
import struct
import subprocess
import tempfile
import termios
import threading
import time
import urllib.parse
import urllib.request
from base64 import urlsafe_b64encode

ROOT = Path(__file__).resolve().parents[1]
PI = ROOT / "node_modules/.bin/pi"


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def send_json(self, body):
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps(body).encode())

    def do_GET(self):
        if self.path == "/.well-known/openid-configuration":
            self.send_json(dict(issuer=base, authorization_endpoint=base + "/authorize",
                                token_endpoint=base + "/token"))
        elif self.path == "/v1/models" and self.headers.get("Authorization") == "Bearer fixture":
            self.send_json({"data": [{"id": self.server.model}]})
        else:
            self.send_error(403)

    def do_POST(self):
        data = self.rfile.read(int(self.headers["Content-Length"]))
        if self.path == "/token":
            params = urllib.parse.parse_qs(data.decode())
            digest = hashlib.sha256(params["code_verifier"][0].encode()).digest()
            assert urlsafe_b64encode(digest).decode().rstrip("=") == self.server.challenge
            self.send_json(dict(token_type="Bearer", access_token="fixture", expires_in=3600))
            return
        assert self.path == "/v1/chat/completions"
        assert self.headers["Authorization"] == "Bearer fixture"
        assert json.loads(data)["model"] == self.server.model
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        self.wfile.write(b'data: {"choices":[{"index":0,"delta":{"content":"fixture-reply"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')


output = queue.Queue()

def drain():
    try:
        while proc.poll() is None:
            if not select.select([master], [], [], .1)[0]:
                continue
            chunk = os.read(master, 65536)
            output.put(chunk.decode(errors="replace"))
    except OSError:
        pass

def wait_for(text):
    print("Waiting for", text, flush=True)
    end = time.monotonic() + 30
    display = ""
    while time.monotonic() < end:
        try:
            display += output.get(timeout=.25)
            if text in display:
                return display
        except queue.Empty:
            pass
    raise AssertionError((text, re.sub(r"\x1b\[.*?[A-Za-z]", "", display)[-1200:]))


with tempfile.TemporaryDirectory() as temp:
    home = Path(temp)
    tar = subprocess.check_output(["npm", "pack", "--silent", "--pack-destination", temp], cwd=ROOT, text=True).strip()
    subprocess.run(["npm", "install", "--prefer-offline", "--ignore-scripts", "--legacy-peer-deps",
                    "--no-audit", "--prefix", temp, str(home / tar)], check=True)
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
                    "-subj", "/CN=localhost", "-addext", "subjectAltName=IP:127.0.0.1",
                    "-keyout", "key", "-out", "cert"], cwd=temp, check=True, stderr=subprocess.PIPE)
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain(home / "cert", home / "key")
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    server.model = "sample-one"
    base = f"https://127.0.0.1:{server.server_port}"
    threading.Thread(target=server.serve_forever, daemon=True).start()
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        redirect = f"http://127.0.0.1:{sock.getsockname()[1]}/callback"
    profile = home / "profile"
    profile.mkdir()
    (profile / "oauth2.json").write_text(json.dumps({"providers": {"fixture": {
        "baseUrl": base + "/v1", "oauth": {"issuer": base, "clientId": "cli", "redirectUri": redirect}}}}))
    # Pi invokes the browser with the authorization URL. Capture it locally.
    for app in ("open", "xdg-open"):
        helper = home / app
        helper.write_text('#!/bin/sh\nprintf "%s\\n" "$@" > "$HOME/url"\n')
        helper.chmod(0o755)
    env = dict(HOME=temp, TERM="xterm-256color", PATH=temp + ":" + os.environ["PATH"],
               PI_CODING_AGENT_DIR=str(profile), NODE_EXTRA_CA_CERTS=str(home / "cert"),
               PI_SKIP_VERSION_CHECK="1", BROWSER=str(home / "open"))
    package = home / "node_modules/pi-oauth2"
    subprocess.run([str(PI), "install", str(package)], cwd=temp, env=env, check=True, timeout=30)
    args = [str(PI),
            "--no-session", "--no-tools", "--no-skills", "--no-context-files"]
    for first in (True, False):
        output = queue.Queue()
        server.model = "sample-one" if first else "sample-two"
        master, slave = pty.openpty()
        fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 36, 140, 0, 0))
        proc = subprocess.Popen(args, cwd=temp, env=env, stdin=slave, stdout=slave, stderr=slave)
        reader = threading.Thread(target=drain, daemon=True)
        reader.start()
        try:
            wait_for("No models available")
            if first:
                os.write(master, b"/login fixture\r")
                wait_for("Login to fixture")
                for _ in range(150):
                    if (home / "url").exists():
                        break
                    time.sleep(.1)
                url = (home / "url").read_text().strip().splitlines()[-1]
                q = urllib.parse.parse_qs(urllib.parse.urlparse(url).query)
                server.challenge = q["code_challenge"][0]
                assert q["redirect_uri"] == [redirect]
                urllib.request.build_opener(urllib.request.ProxyHandler({})).open(redirect + "?code=test&state=" + q["state"][0], timeout=5).close()
                wait_for("Logged in to fixture")
            time.sleep(1)
            os.write(master, f"/model fixture/{server.model}\r".encode())
            wait_for(server.model)
            time.sleep(1)
            os.write(master, b"Hello\r")
            wait_for("fixture-reply")
        finally:
            proc.kill()
            proc.wait(timeout=10)
            reader.join(timeout=2)
            os.close(master)
            os.close(slave)
    assert "sample-one" not in (profile / "models-store.json").read_text()
    server.shutdown()
    print("Packed Pi login, streaming and live rediscovery passed")
