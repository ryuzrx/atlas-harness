"""Runs the user's app and serves it to the IDE through a loopback preview.

The preview has its own port, so the app can never share an origin with Atlas or read its token.
It only ever forwards to this Mac, whatever address the app prints.
"""
from __future__ import annotations

import asyncio
import contextlib
import json
import mimetypes
import os
import re
import signal
import socket
import time
from pathlib import Path
from typing import Any, Dict, List, Optional
from urllib.parse import urlsplit

import httpx
import uvicorn
import websockets
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import FileResponse, HTMLResponse, PlainTextResponse, Response, StreamingResponse
from starlette.routing import Route, WebSocketRoute
from starlette.websockets import WebSocket, WebSocketDisconnect

from ..db import DB
from ..events import EventBus
from ..security import PermissionDenied, resolve_in_workspace, sandbox_wrap, scrubbed_env, shell_argv

ANSI = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07")
LOCAL_URL = re.compile(r"https?://(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])(?::\d+)?[^\s'\"<>]*")
HOP = {"connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailers", "transfer-encoding", "upgrade",
       "host", "content-length", "accept-encoding"}
DROP_BACK = HOP | {"content-encoding", "content-security-policy", "content-security-policy-report-only", "x-frame-options"}
POINT_JS = (Path(__file__).parent / "point.js").read_text()
TAG = b'<script src="/__atlas/point.js"></script>'
START_TIMEOUT = 180


class RunError(Exception):
    pass


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def _read(p: Path, n: int = 200_000) -> str:
    try:
        return p.read_text(errors="replace")[:n] if p.is_file() else ""
    except OSError:
        return ""


def detect(root: Path) -> Dict[str, Any]:
    """Work out how to run and test a project from its own files. Nothing is executed."""
    out: Dict[str, Any] = {"command": "", "static": None, "test": ""}
    try:
        pkg = json.loads(_read(root / "package.json") or "{}")
    except ValueError:
        pkg = {}
    scripts = pkg.get("scripts") if isinstance(pkg, dict) and isinstance(pkg.get("scripts"), dict) else {}
    pm = "pnpm" if (root / "pnpm-lock.yaml").exists() else "yarn" if (root / "yarn.lock").exists() else \
        "bun" if (root / "bun.lockb").exists() or (root / "bun.lock").exists() else "npm"
    setup = "" if not pkg or not (pkg.get("dependencies") or pkg.get("devDependencies")) or (root / "node_modules").exists() else f"{pm} install && "
    script = next((s for s in ("dev", "start", "serve") if s in scripts), None)
    if script:
        out["command"] = f"{setup}{pm} run {script}"
    test = str(scripts.get("test") or "")
    if test and "no test specified" not in test:
        out["test"] = f"{setup}{pm} test"
    if not out["command"]:
        if (root / "manage.py").is_file():
            out["command"] = "python3 manage.py runserver $PORT"
        else:
            for name in ("app.py", "main.py", "server.py"):
                src = _read(root / name)
                if re.search(r"^\s*(from|import)\s+(flask|fastapi|bottle|aiohttp|tornado|http\.server|streamlit)\b", src, re.M):
                    mod = name[:-3]
                    out["command"] = (f"streamlit run {name} --server.port $PORT --server.headless true" if "streamlit" in src else
                                      f"python3 -m uvicorn {mod}:app --port $PORT" if "fastapi" in src and "uvicorn.run" not in src else
                                      f"python3 -m flask --app {mod} run --port $PORT" if re.search(r"\bflask\b", src) and ".run(" not in src else
                                      f"python3 {name}")
                    break
    if not out["command"]:
        out["static"] = next((d for d in (".", "public", "web", "www", "site", "docs", "src") if (root / d / "index.html").is_file()), None)
    if not out["test"]:
        if (root / "Cargo.toml").is_file():
            out["test"] = "cargo test"
        elif (root / "go.mod").is_file():
            out["test"] = "go test ./..."
        elif (root / "Package.swift").is_file():
            out["test"] = "swift test"
        elif (root / "pytest.ini").is_file() or "pytest" in _read(root / "pyproject.toml") or \
                any(root.glob("test_*.py")) or any(root.glob("tests/test_*.py")):
            out["test"] = "python3 -m pytest -q"
    return out


def run_config(project: Dict[str, Any], root: Optional[Path] = None) -> Dict[str, Any]:
    found = detect(root or Path(project["path"]))
    saved = (project.get("config") or {}).get("ide_run") or {}
    cfg = {**found, "detected": dict(found)}
    if saved.get("command"):
        cfg.update(command=str(saved["command"]), static=None)
    if saved.get("test"):
        cfg["test"] = str(saved["test"])
    return cfg


def local_target(url: str) -> Optional[str]:
    """Normalise an address the app printed. Anything that is not this Mac is refused."""
    u = urlsplit(url)
    try:
        port = u.port or (443 if u.scheme == "https" else 80)
    except ValueError:
        return None
    if u.scheme not in ("http", "https") or u.hostname not in ("localhost", "127.0.0.1", "0.0.0.0", "::1", "::"):
        return None
    host = "127.0.0.1" if u.hostname in ("0.0.0.0", "::") else "[::1]" if u.hostname == "::1" else u.hostname
    return f"{u.scheme}://{host}:{port}"


class _Server(uvicorn.Server):
    @contextlib.contextmanager
    def capture_signals(self):  # the main Atlas server owns the process's signals
        yield


class Preview:
    """Loopback server in front of the running app, or of a plain folder of HTML."""

    def __init__(self, target: Optional[str] = None, folder: Optional[Path] = None):
        self.target, self.folder = target, folder
        self.port = 0
        self.client = httpx.AsyncClient(timeout=httpx.Timeout(60, connect=5), follow_redirects=False, trust_env=False, verify=False)
        self.server: Optional[_Server] = None
        self.task: Optional[asyncio.Task] = None

    @property
    def url(self) -> str:
        return f"http://127.0.0.1:{self.port}"

    async def start(self) -> None:
        sock = socket.socket()
        sock.bind(("127.0.0.1", 0))
        self.port = sock.getsockname()[1]
        methods = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]
        app = Starlette(routes=[WebSocketRoute("/{path:path}", self._ws), Route("/{path:path}", self._http, methods=methods)])
        self.server = _Server(uvicorn.Config(app, log_level="error", lifespan="off", access_log=False, server_header=False))
        self.task = asyncio.ensure_future(self.server.serve(sockets=[sock]))
        for _ in range(200):
            if self.server.started:
                return
            await asyncio.sleep(0.01)
        raise RunError("The preview could not start.")

    async def stop(self) -> None:
        if self.server and self.task:
            self.server.should_exit = self.server.force_exit = True
            with contextlib.suppress(Exception):
                await asyncio.wait_for(self.task, 5)
        await self.client.aclose()

    def _local(self, headers: Any) -> bool:
        return (headers.get("host") or "").rsplit(":", 1)[0] in ("127.0.0.1", "localhost")

    async def _http(self, request: Request) -> Response:
        if not self._local(request.headers):
            return PlainTextResponse("Forbidden host", 403)
        if request.url.path == "/__atlas/point.js":
            return Response(POINT_JS, media_type="text/javascript", headers={"Cache-Control": "no-store"})
        return self._file(request.url.path) if self.folder else await self._forward(request)

    def _file(self, path: str) -> Response:
        assert self.folder
        try:
            f = resolve_in_workspace(self.folder, path.lstrip("/") or "index.html")
            if f.is_dir():
                f = resolve_in_workspace(self.folder, str(f.relative_to(self.folder.resolve()) / "index.html"))
        except PermissionDenied:
            return PlainTextResponse("Not found", 404)
        if not f.is_file():
            return PlainTextResponse("Not found", 404)
        headers = {"Cache-Control": "no-store"}
        if f.suffix.lower() in (".html", ".htm"):
            return HTMLResponse(inject(f.read_bytes()), headers=headers)
        return FileResponse(f, media_type=mimetypes.guess_type(f.name)[0], headers=headers)

    async def _forward(self, request: Request) -> Response:
        assert self.target
        headers = [(k, v) for k, v in request.headers.items() if k not in HOP]
        headers = [(k, self.target if k == "origin" else v.replace(self.url, self.target) if k == "referer" else v) for k, v in headers]
        url = self.target + request.url.path + (f"?{request.url.query}" if request.url.query else "")
        has_body = request.headers.get("content-length", "0") != "0" or "transfer-encoding" in request.headers
        try:
            back = await self.client.send(self.client.build_request(request.method, url, headers=[*headers, ("accept-encoding", "identity")],
                                                                    content=request.stream() if has_body else None), stream=True)
        except httpx.HTTPError:
            return PlainTextResponse("Your app is not answering yet.", 502)
        html = "text/html" in back.headers.get("content-type", "")
        raw = [(k.lower(), v) for k, v in back.headers.multi_items() if k.lower() not in DROP_BACK]
        raw = [(k, v.replace(self.target, "", 1) or "/" if k == "location" and v.startswith(self.target) else v) for k, v in raw]
        out: Response
        if html:
            body = await back.aread()
            await back.aclose()
            out = Response(inject(body) if request.method != "HEAD" else b"", back.status_code)
        else:
            async def stream():
                try:
                    async for chunk in back.aiter_bytes():
                        yield chunk
                except httpx.HTTPError:
                    return
                finally:
                    await back.aclose()
            out = StreamingResponse(stream(), back.status_code)
        keep = [h for h in out.raw_headers if h[0] == b"content-length"]
        out.raw_headers = keep + [(k.encode("latin-1"), v.encode("latin-1", "replace")) for k, v in raw]
        return out

    async def _ws(self, ws: WebSocket) -> None:
        """Hot reload and app sockets."""
        origin = ws.headers.get("origin")
        if not self.target or not self._local(ws.headers) or (origin and origin not in (self.url, f"http://localhost:{self.port}")):
            await ws.close(4403)
            return
        url = "ws" + self.target[4:] + ws.url.path + (f"?{ws.url.query}" if ws.url.query else "")
        extra = {"Cookie": ws.headers["cookie"]} if "cookie" in ws.headers else {}
        try:
            up = await websockets.connect(url, subprotocols=ws.scope.get("subprotocols") or None, origin=self.target,  # type: ignore[arg-type]
                                          extra_headers=extra, max_size=None, open_timeout=5)
        except (OSError, websockets.WebSocketException, asyncio.TimeoutError):
            await ws.close(1011)
            return
        await ws.accept(up.subprotocol)

        async def down() -> None:
            async for m in up:
                await (ws.send_text(m) if isinstance(m, str) else ws.send_bytes(m))

        async def upward() -> None:
            while True:
                m = await ws.receive()
                if m["type"] == "websocket.disconnect":
                    return
                await up.send(m["text"] if m.get("text") is not None else m["bytes"])

        jobs = [asyncio.ensure_future(down()), asyncio.ensure_future(upward())]
        try:
            await asyncio.wait(jobs, return_when=asyncio.FIRST_COMPLETED)
        finally:
            for j in jobs:
                j.cancel()
            await asyncio.gather(*jobs, return_exceptions=True)
            await up.close()
            with contextlib.suppress(RuntimeError, WebSocketDisconnect):
                await ws.close()


def inject(html: bytes) -> bytes:
    m = re.search(rb"<head[^>]*>", html, re.I) or re.search(rb"<html[^>]*>", html, re.I) or re.match(rb"\s*<!doctype[^>]*>", html, re.I)
    at = m.end() if m else 0
    return html[:at] + TAG + html[at:]


class Run:
    def __init__(self, key: str, root: Path, cfg: Dict[str, Any]):
        self.key, self.root, self.cfg = key, root, cfg
        self.status, self.error = "starting", ""
        self.log: List[str] = []
        self.proc: Optional[asyncio.subprocess.Process] = None
        self.preview: Optional[Preview] = None
        self.reader: Optional[asyncio.Task] = None
        self.found: Optional[str] = None
        self.started = time.time()

    def view(self) -> Dict[str, Any]:
        return {"status": self.status, "error": self.error, "command": self.cfg.get("command") or "",
                "url": self.preview.url if self.preview and self.status == "running" else None,
                "target": self.preview.target if self.preview else None, "log": "".join(self.log)[-12000:], "started_at": self.started}


class RunManager:
    def __init__(self, db: DB, bus: EventBus):
        self.db, self.bus = db, bus
        self.runs: Dict[str, Run] = {}
        self.starting: Dict[str, asyncio.Lock] = {}

    def view(self, key: str) -> Dict[str, Any]:
        r = self.runs.get(key)
        return r.view() if r else {"status": "stopped", "error": "", "command": "", "url": None, "target": None, "log": ""}

    def _changed(self, run: Run) -> None:
        self.bus.changed("run", run.key)

    async def start(self, key: str, root: Path, cfg: Dict[str, Any]) -> Run:
        """Start the app (or return the one already running) and wait until it answers."""
        async with self.starting.setdefault(key, asyncio.Lock()):
            cur = self.runs.get(key)
            if cur and cur.status == "running":
                return cur
            await self.stop(key)
            if not cfg.get("command") and not cfg.get("static"):
                raise RunError("Atlas couldn't tell how to run this project. Type the command you use to start it.")
            run = self.runs[key] = Run(key, root, cfg)
            self._changed(run)
            try:
                if cfg.get("command"):
                    await self._launch(run)
                else:
                    run.preview = Preview(folder=root / str(cfg["static"]))
                    await run.preview.start()
                run.status = "running"
            except asyncio.CancelledError:
                await self.stop(key)
                raise
            except (RunError, OSError) as e:
                error = str(e)
                await self._kill(run)
                run.status, run.error = "failed", error
                self._changed(run)
                raise RunError(error)
            self._changed(run)
            return run

    async def _launch(self, run: Run) -> None:
        port = free_port()
        s = self.db.settings()
        argv = shell_argv(run.cfg["command"])
        if s.get("execution.sandbox_commands", True):
            argv = sandbox_wrap(argv, run.root, bool(s.get("execution.allow_network_in_commands", True)))
        env = scrubbed_env({"PORT": str(port), "BROWSER": "none", "FORCE_COLOR": "0", "NO_COLOR": "1", "PYTHONUNBUFFERED": "1"})
        run.proc = await asyncio.create_subprocess_exec(*argv, cwd=str(run.root), env=env, stdin=asyncio.subprocess.DEVNULL,
                                                        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT, start_new_session=True)
        run.reader = asyncio.ensure_future(self._read(run))
        guess, deadline = f"http://127.0.0.1:{port}", time.monotonic() + START_TIMEOUT
        while time.monotonic() < deadline:
            if run.proc.returncode is not None:
                await asyncio.sleep(0.1)
                tail = [ln for ln in "".join(run.log).splitlines() if ln.strip()][-3:]
                raise RunError("Your app stopped before it was ready." + ("\n" + "\n".join(tail) if tail else ""))
            for url in dict.fromkeys(u for u in (run.found, guess) if u):
                if await self._answers(url):
                    run.preview = Preview(target=url)
                    await run.preview.start()
                    return
            await asyncio.sleep(0.25)
        raise RunError("Your app started, but never opened a web page.")

    @staticmethod
    async def _answers(url: str) -> bool:
        try:
            async with httpx.AsyncClient(timeout=10, trust_env=False, verify=False) as c:
                return (await c.get(url + "/", headers={"accept": "text/html"})).status_code < 600
        except httpx.HTTPError:
            return False

    async def _read(self, run: Run) -> None:
        assert run.proc and run.proc.stdout
        last = 0.0
        while True:
            chunk = await run.proc.stdout.read(8192)
            if not chunk:
                break
            run.log.append(ANSI.sub("", chunk.decode(errors="replace")))
            if len(run.log) > 400:
                run.log = ["".join(run.log)[-40000:]]
            if not run.found:
                for m in LOCAL_URL.finditer("".join(run.log)):
                    run.found = local_target(m.group(0).rstrip(".,;)"))
                    if run.found:
                        break
            if time.monotonic() - last > 0.5:
                last = time.monotonic()
                self._changed(run)
        await run.proc.wait()
        if run.status == "running":
            run.status, run.error = "failed", "Your app stopped."
            if run.preview:
                await run.preview.stop()
        self._changed(run)

    async def _kill(self, run: Run) -> None:
        if run.proc and run.proc.returncode is None:
            for sig, wait in ((signal.SIGTERM, 3), (signal.SIGKILL, 3)):
                try:
                    os.killpg(run.proc.pid, sig)
                except ProcessLookupError:
                    break
                try:
                    await asyncio.wait_for(asyncio.shield(run.proc.wait()), wait)
                    break
                except asyncio.TimeoutError:
                    continue
        if run.reader:
            run.reader.cancel()
            await asyncio.gather(run.reader, return_exceptions=True)
        if run.preview:
            await run.preview.stop()

    async def stop(self, key: str) -> None:
        run = self.runs.pop(key, None)
        if run:
            run.status = "stopped"
            await self._kill(run)
            self._changed(run)

    async def stop_all(self) -> None:
        for key in list(self.runs):
            await self.stop(key)
