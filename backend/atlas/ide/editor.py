"""VS Code's open-source editor inside Atlas IDE, with its plugins.

The editor is a separate Node program. It listens only on a socket file in a private folder, so nothing on the network and no
web page can reach it. Atlas puts two small loopback doors in front of it:

* one for the editor page. Every address starts with a long secret, so the preview of someone's app, which shares the host
  name 127.0.0.1 and therefore its cookies, has nothing it could read or guess. No cookie is ever used.
* one for plugin pages (webviews). It has its own port and so its own origin: a plugin's page can't reach into the editor's.

A plugin inside the editor (editor_ext) talks back to Atlas over a socket of its own, with a key that is good for nothing else.
"""
from __future__ import annotations

import asyncio
import contextlib
import hmac
import html
import json
import mimetypes
import os
import re
import secrets
import shutil
import signal
import socket
import tempfile
from pathlib import Path
from typing import Any, Awaitable, Callable, Dict, List, Optional, Set, Tuple
from urllib.parse import parse_qs, urlsplit

from ..config import data_dir
from ..security import PermissionDenied, resolve_in_workspace

HEAD_LIMIT, HEAD_SECONDS, START_SECONDS = 64 * 1024, 30, 30
CONFIG = re.compile(r'(<meta id="vscode-workbench-web-configuration" data-settings=")([^"]*)(">)')
NONCE = re.compile(r'<script nonce="([^"]+)"')
WEBVIEWS = "out/vs/workbench/contrib/webview/browser/pre"
BRIDGE, STYLE = Path(__file__).parent / "editor.js", Path(__file__).parent / "editor.css"
FONTS = {f"/atlas/{w}.woff2": Path(__file__).parent / f"jetbrains-mono-latin-{w}-normal.woff2" for w in (400, 700)}
EXTENSION = Path(__file__).parent / "editor_ext"
MONO = "'JetBrains Mono', ui-monospace, 'SF Mono', Menlo, monospace"
# What the workbench may ask for beyond its own origin. Plugin pages come from their own port, added when the page is served.
UNWANTED = ("updateEndpoint", "telemetryEndpoint", "serviceWorker", "voiceWsUrl", "logoutEndpoint", "proxyEndpointTemplate")


class EditorError(Exception):
    pass


def bundle() -> Optional[Path]:
    """Where the editor is: in the built app next to the engine, or built into the repository by scripts/get_editor.sh."""
    here = Path(__file__).resolve()
    for d in ([Path(os.environ["ATLAS_EDITOR_DIR"])] if os.environ.get("ATLAS_EDITOR_DIR") else []) + \
            [here.parents[3] / "editor", here.parents[3] / "apps/ide/build/editor"]:
        if (d / "node").is_file() and (d / "server/out/server-main.js").is_file():
            return d
    return None


def defaults(s: Dict[str, Any]) -> Dict[str, Any]:
    """How the editor starts out: black, square, quiet. People can still change any of it in the editor's own settings."""
    return {
        **from_prefs(s), "editor.fontFamily": MONO, "editor.fontLigatures": False, "editor.lineHeight": 1.65, "terminal.integrated.fontFamily": MONO, "terminal.integrated.lineHeight": 1.25,
        "editor.minimap.enabled": False, "editor.renderLineHighlight": "line", "editor.cursorBlinking": "smooth", "editor.overviewRulerBorder": False, "editor.stickyScroll.enabled": False,
        "workbench.colorTheme": "Atlas", "workbench.preferredDarkColorTheme": "Atlas", "workbench.preferredLightColorTheme": "Atlas", "window.autoDetectColorScheme": False,
        "workbench.iconTheme": None, "workbench.experimental.modernUI": False, "workbench.shadows": False, "workbench.startupEditor": "none", "workbench.tips.enabled": False, "workbench.welcomePage.walkthroughs.openOnInstall": False,
        "workbench.activityBar.location": "hidden", "workbench.layoutControl.enabled": False, "workbench.navigationControl.enabled": False, "workbench.secondarySideBar.defaultVisibility": "hidden",
        "window.commandCenter": False, "window.menuBarVisibility": "hidden", "window.customTitleBarVisibility": "never", "window.confirmBeforeClose": "never",
        "chat.disableAIFeatures": True, "chat.commandCenter.enabled": False, "telemetry.telemetryLevel": "off", "workbench.enableExperiments": False, "workbench.settings.enableNaturalLanguageSearch": False,
        "extensions.webWorker": False, "extensions.autoUpdate": False, "extensions.ignoreRecommendations": True, "update.mode": "none", "git.openRepositoryInParentFolders": "never", "explorer.compactFolders": False,
        "security.workspace.trust.startupPrompt": "once", "security.workspace.trust.banner": "never",
    }


def from_prefs(s: Dict[str, Any]) -> Dict[str, Any]:
    """The Atlas settings that are about code, in the editor's words."""
    return {"editor.fontSize": s["ide.font_size"], "editor.tabSize": s["ide.tab_size"], "editor.wordWrap": "on" if s["ide.word_wrap"] else "off",
            "files.autoSave": "afterDelay" if s["ide.autosave"] else "off", "files.autoSaveDelay": 1000, "terminal.integrated.fontSize": s["ide.terminal_font_size"]}


def rewrite_page(page: str, *, config: Dict[str, Any], bridge: str) -> str:
    """Set the editor up for Atlas as its page goes by."""
    m = CONFIG.search(page)
    nonce = NONCE.search(page)
    if not m or not nonce:
        raise EditorError("This build of the editor can't be used with Atlas.")
    c = json.loads(html.unescape(m.group(2)))
    product = {k: v for k, v in (c.get("productConfiguration") or {}).items() if k not in UNWANTED}
    product.update(nameShort="Atlas IDE", nameLong="Atlas IDE", enableTelemetry=False, **config.pop("productConfiguration", {}))
    c.update(config, productConfiguration=product, isEnabledCoderGettingStarted=False)
    page = page[:m.start(2)] + html.escape(json.dumps(c), quote=True) + page[m.end(2):]
    first = page.index("<script nonce=")
    return page[:first] + f'<script nonce="{nonce.group(1)}">{bridge}</script><style>{STYLE.read_text()}</style>' + page[first:]


async def read_head(reader: asyncio.StreamReader) -> Tuple[str, str, str, List[Tuple[str, str]]]:
    raw = await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), HEAD_SECONDS)
    first, *rest = raw[:-4].decode("latin-1").split("\r\n")
    parts = first.split(" ")
    if len(parts) != 3 or not parts[1].startswith("/"):
        raise ValueError("not a request")
    headers = []
    for line in rest:
        k, sep, v = line.partition(":")
        if not sep or not k or k != k.strip():   # no folded or malformed headers: both sides must read the same request
            raise ValueError("bad header")
        headers.append((k, v.strip()))
    return parts[0], parts[1], parts[2], headers


def answer(status: str, body: bytes = b"", kind: str = "text/plain; charset=utf-8", extra: Optional[Dict[str, str]] = None) -> bytes:
    h = {"Content-Type": kind, "Content-Length": str(len(body)), "Connection": "close", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", **(extra or {})}
    return (f"HTTP/1.1 {status}\r\n" + "".join(f"{k}: {v}\r\n" for k, v in h.items()) + "\r\n").encode("latin-1") + body


async def pipe(a: asyncio.StreamReader, b: asyncio.StreamWriter) -> None:
    with contextlib.suppress(ConnectionError, asyncio.IncompleteReadError):
        while True:
            chunk = await a.read(64 * 1024)
            if not chunk:
                break
            b.write(chunk)
            await b.drain()
    with contextlib.suppress(OSError, RuntimeError):
        b.write_eof()


def bind(want: int) -> socket.socket:
    """The editor remembers its layout by address, so the usual port is used again when it's free."""
    for port in (want, 0):
        s = socket.socket()
        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            s.bind(("127.0.0.1", port))
            return s
        except OSError:
            s.close()
    raise EditorError("No free port for the editor.")


class Link:
    """One open project window's plugin."""

    def __init__(self, project: str, send: Callable[[Dict[str, Any]], Awaitable[None]]):
        self.project, self.send = project, send
        self.state: Dict[str, Any] = {"dirty": [], "active": None, "problems": 0, "views": []}


class Editor:
    def __init__(self, S_settings: Callable[[], Dict[str, Any]], project_at: Callable[[str], Optional[Dict[str, Any]]]):
        self.settings, self.project_at = S_settings, project_at
        self.key = secrets.token_urlsafe(32)
        self.secret, self.view_secret = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
        self.lock = asyncio.Lock()
        self.proc: Optional[asyncio.subprocess.Process] = None
        self.private: Optional[Path] = None
        self.doors: List[asyncio.AbstractServer] = []
        self.port = self.view_port = 0
        self.atlas = ""
        self.links: Dict[str, List[Link]] = {}
        self.piping: Set[asyncio.Task] = set()

    # ------------------------------------------------------------ on and off
    @property
    def home(self) -> Path:
        return data_dir() / "editor"

    def running(self) -> bool:
        return bool(self.proc and self.proc.returncode is None and self.doors)

    async def open(self, folder: str, atlas: str) -> str:
        """Start the editor if needed and return the address of one project's window."""
        async with self.lock:
            if not self.running():
                await self.stop()
                try:
                    await self._start(atlas)
                except BaseException:
                    await self.stop()
                    raise
        from urllib.parse import quote
        return f"http://127.0.0.1:{self.port}/{self.secret}/?folder={quote(folder)}"

    async def _start(self, atlas: str) -> None:
        where = bundle()
        if not where:
            raise EditorError("The editor isn't in this build.")
        self.atlas = atlas
        user = self.home / "data/User"
        (user / "globalStorage/atlas.ide").mkdir(parents=True, exist_ok=True)
        os.chmod(self.home, 0o700)
        self._install_own()
        link = user / "globalStorage/atlas.ide/link.json"
        link.unlink(missing_ok=True)
        with os.fdopen(os.open(link, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as f:
            json.dump({"url": atlas.replace("http", "ws", 1) + "/api/ide/editor/link", "key": self.key}, f)
        self.private = Path(tempfile.mkdtemp(prefix="atlas-"))   # 0700; short, because socket paths have a small limit
        env = {k: v for k, v in os.environ.items() if not k.startswith(("ATLAS_", "VSCODE_", "PYTHONNOUSERSITE", "PYTHONDONTWRITE", "PYTHONUNBUFFERED"))}
        log = open(data_dir() / "editor/server.log", "wb")
        try:
            self.proc = await asyncio.create_subprocess_exec(
                str(where / "node"), str(where / "server/out/server-main.js"), "--socket-path", str(self.sock), "--without-connection-token",
                "--server-data-dir", str(self.home), "--extensions-dir", str(self.home / "plugins"), "--shared-data-dir", str(self.home / "shared"),
                "--accept-server-license-terms", "--telemetry-level", "off",
                "--reconnection-grace-time", "20",   # a closed window never comes back, and its plugins would stay in memory for hours
                stdin=asyncio.subprocess.DEVNULL, stdout=log, stderr=log, env=env, cwd=str(self.home), start_new_session=True)
        finally:
            log.close()
        for _ in range(START_SECONDS * 20):
            if self.proc.returncode is not None:
                raise EditorError("The editor didn't start. " + (self.home / "server.log").read_text(errors="replace")[-600:])
            with contextlib.suppress(OSError):
                _r, w = await asyncio.open_unix_connection(str(self.sock))
                w.close()
                break
            await asyncio.sleep(0.05)
        else:
            raise EditorError("The editor took too long to start.")
        saved: Dict[str, Any] = {}
        with contextlib.suppress(OSError, ValueError):
            saved = json.loads((self.home / "ports.json").read_text())
        a, b = bind(int(saved.get("editor") or 0)), bind(int(saved.get("views") or 0))
        self.port, self.view_port = a.getsockname()[1], b.getsockname()[1]
        self.doors = [await asyncio.start_server(self._editor_door, sock=a, limit=HEAD_LIMIT), await asyncio.start_server(self._view_door, sock=b, limit=HEAD_LIMIT)]
        (self.home / "ports.json").write_text(json.dumps({"editor": self.port, "views": self.view_port}))

    @property
    def sock(self) -> Path:
        assert self.private
        return self.private / "s"

    def _install_own(self) -> None:
        """Atlas's own plugin, refreshed on every start so it always matches this version."""
        where = bundle()
        assert where
        to = where / "server/extensions/atlas"
        if not (to / "package.json").is_file():   # built apps carry it already; the bundle may be read-only and signed
            shutil.copytree(EXTENSION, to, dirs_exist_ok=True)

    async def stop(self) -> None:
        for d in self.doors:
            d.close()
        self.doors = []
        for t in list(self.piping):
            t.cancel()
        p, self.proc = self.proc, None
        if p and p.returncode is None:
            with contextlib.suppress(ProcessLookupError, PermissionError):
                os.killpg(p.pid, signal.SIGTERM)
            try:
                await asyncio.wait_for(p.wait(), 4)
            except asyncio.TimeoutError:
                with contextlib.suppress(ProcessLookupError, PermissionError):
                    os.killpg(p.pid, signal.SIGKILL)
                await p.wait()
        if self.private:
            shutil.rmtree(self.private, ignore_errors=True)
            self.private = None

    # ------------------------------------------------------------ the doors
    def _inside(self, target: str, headers: List[Tuple[str, str]], port: int, secret: str) -> Optional[str]:
        """The path behind the secret, or None for anyone who doesn't belong here."""
        hosts = [v for k, v in headers if k.lower() == "host"]
        if hosts != [f"127.0.0.1:{port}"]:
            return None
        path, slash, rest = target[1:].partition("/")
        return "/" + rest if slash and hmac.compare_digest(path.encode("latin-1"), secret.encode()) else None

    async def _editor_door(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        me = asyncio.current_task()
        assert me
        self.piping.add(me)
        try:
            method, target, version, headers = await read_head(reader)
            path = self._inside(target, headers, self.port, self.secret)
            origin = next((v for k, v in headers if k.lower() == "origin"), None)
            if path is None or origin not in (None, f"http://127.0.0.1:{self.port}"):
                writer.write(answer("403 Forbidden", b"Forbidden"))
            elif method == "POST" and path == "/mint-key":
                writer.write(answer("200 OK", self._half_key(), "application/octet-stream"))
            elif method == "GET" and path in FONTS:
                writer.write(answer("200 OK", FONTS[path].read_bytes(), "font/woff2"))
            elif method == "GET" and urlsplit(path).path == "/":
                writer.write(await self._page(path))
            else:
                await self._through(method, path, version, headers, reader, writer)
            await writer.drain()
        except (ValueError, asyncio.IncompleteReadError, asyncio.LimitOverrunError, asyncio.TimeoutError, OSError, EditorError):
            with contextlib.suppress(OSError, RuntimeError):
                writer.write(answer("502 Bad Gateway"))
        finally:
            self.piping.discard(me)
            with contextlib.suppress(OSError, RuntimeError):
                writer.close()

    async def _through(self, method: str, path: str, version: str, headers: List[Tuple[str, str]], reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        up_reader, up = await asyncio.open_unix_connection(str(self.sock))
        socketed = any(k.lower() == "upgrade" for k, _ in headers)
        # one request per connection, so nothing after it can slip past the check above
        keep = [(k, v) for k, v in headers if k.lower() not in ("cookie",) + (() if socketed else ("connection", "keep-alive"))]
        up.write((f"{method} {path} {version}\r\n" + "".join(f"{k}: {v}\r\n" for k, v in keep) + ("" if socketed else "Connection: close\r\n") + "\r\n").encode("latin-1"))
        out = asyncio.ensure_future(pipe(reader, up))
        try:
            await pipe(up_reader, writer)
        finally:
            out.cancel()
            await asyncio.gather(out, return_exceptions=True)
            up.close()

    async def _page(self, path: str) -> bytes:
        r, w = await asyncio.open_unix_connection(str(self.sock), limit=8 * 1024 * 1024)
        try:
            w.write(f"GET /?{urlsplit(path).query} HTTP/1.0\r\nHost: 127.0.0.1:{self.port}\r\nAccept-Encoding: identity\r\n\r\n".encode("latin-1"))
            raw = await asyncio.wait_for(r.read(-1), HEAD_SECONDS)
        finally:
            w.close()
        head, _, body = raw.partition(b"\r\n\r\n")
        lines = head.decode("latin-1").split("\r\n")
        if " 200 " not in lines[0] + " ":
            raise EditorError(lines[0])
        got = {k.lower(): v.strip() for k, _, v in (x.partition(":") for x in lines[1:])}
        if got.get("transfer-encoding") == "chunked":
            body = unchunk(body)
        folder = (parse_qs(urlsplit(path).query).get("folder") or [""])[0]
        project = self.project_at(folder)
        views = f"http://127.0.0.1:{self.view_port}"
        page = rewrite_page(body.decode(), bridge=BRIDGE.read_text().replace("__ATLAS__", json.dumps(self.atlas)), config={
            "webviewEndpoint": f"{views}/{self.view_secret}", "configurationDefaults": defaults(self.settings()),
            # Folders Atlas made itself hold only what its AIs wrote for you. For any other folder the editor asks before it runs code from it.
            "enableWorkspaceTrust": ((project or {}).get("config") or {}).get("source") != "agent"})
        nonce = NONCE.search(page)
        assert nonce
        policy = got.get("content-security-policy", "")
        policy = policy.replace("frame-src 'self'", f"frame-src 'self' {views}").replace("child-src 'self'", f"child-src 'self' {views}")
        if f"'nonce-{nonce.group(1)}'" not in policy:
            raise EditorError("This build of the editor can't be used with Atlas.")
        return answer("200 OK", page.encode(), "text/html; charset=utf-8", {"Content-Security-Policy": policy + f" frame-ancestors {self.atlas};"})

    def _half_key(self) -> bytes:
        """Half of the key that plugin sign-ins are encrypted with. The other half stays with the editor page."""
        f = self.home / "key-half"
        with contextlib.suppress(FileExistsError):
            with os.fdopen(os.open(f, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as out:
                out.write(secrets.token_bytes(32))
        return f.read_bytes()

    async def _view_door(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        """Only the few files a plugin page starts from. Everything in it is handed over by the editor page."""
        try:
            method, target, _version, headers = await read_head(reader)
            path = self._inside(target, headers, self.view_port, self.view_secret)
            where = bundle()
            out = answer("404 Not Found")
            if path and method == "GET" and where:
                with contextlib.suppress(PermissionDenied, OSError):
                    f = resolve_in_workspace(where / "server" / WEBVIEWS, urlsplit(path).path.lstrip("/") or "index.html")
                    if f.is_file():
                        kind = mimetypes.guess_type(f.name)[0] or "application/octet-stream"
                        policy = {"Content-Security-Policy": f"frame-ancestors {self.atlas} http://127.0.0.1:{self.port} http://127.0.0.1:{self.view_port};"} if f.suffix == ".html" else {}
                        out = answer("200 OK", f.read_bytes(), kind, policy)
            writer.write(out)
            await writer.drain()
        except (ValueError, asyncio.IncompleteReadError, asyncio.LimitOverrunError, asyncio.TimeoutError, OSError):
            pass
        finally:
            with contextlib.suppress(OSError, RuntimeError):
                writer.close()

    # ------------------------------------------------------------ talking to the open windows
    def state(self, pid: str) -> Optional[Dict[str, Any]]:
        links = self.links.get(pid)
        return links[-1].state if links else None

    async def tell(self, pid: str, msg: Dict[str, Any]) -> bool:
        links = self.links.get(pid)
        if not links:
            return False
        await links[-1].send(msg)
        return True

    async def tell_all(self, msg: Dict[str, Any]) -> None:
        for x in [x for xs in self.links.values() for x in xs]:
            with contextlib.suppress(Exception):
                await x.send(msg)


def unchunk(b: bytes) -> bytes:
    out, i = [], 0
    while True:
        j = b.index(b"\r\n", i)
        n = int(b[i:j].split(b";")[0], 16)
        if not n:
            return b"".join(out)
        out.append(b[j + 2:j + 2 + n])
        i = j + 4 + n
