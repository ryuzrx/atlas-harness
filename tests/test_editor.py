"""The VS Code editor in Atlas IDE: who gets past its doors, how its page is set up, and what its plugin may do."""
from __future__ import annotations

import asyncio
import html
import json
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from atlas.config import DEFAULT_SETTINGS
from atlas.ide import editor as ed

EXT = Path(ed.__file__).parent / "editor_ext"
POLICY = "default-src 'self'; frame-src 'self'; child-src 'self'; script-src 'self' 'nonce-abc'"


def page(**config):
    settings = html.escape(json.dumps({"remoteAuthority": "x", "productConfiguration": {"updateEndpoint": "u", "nameShort": "code"}, **config}), quote=True)
    return f'<html><head><meta id="vscode-workbench-web-configuration" data-settings="{settings}"></head><script nonce="abc">boot()</script></html>'


def config_of(text):
    return json.loads(html.unescape(ed.CONFIG.search(text).group(2)))


async def ask(port, path, *headers, method="GET", host=None):
    r, w = await asyncio.open_connection("127.0.0.1", port)
    w.write("\r\n".join([f"{method} {path} HTTP/1.1", f"Host: {host or f'127.0.0.1:{port}'}", *headers, "", ""]).encode())
    raw = await asyncio.wait_for(r.read(-1), 10)
    w.close()
    head, _, body = raw.partition(b"\r\n\r\n")
    return int(head.split(b" ")[1]), head.decode(), body


def with_doors(tmp_path, monkeypatch, check, source="folder"):
    """Run `check` against the real doors, with a stand-in behind them that repeats what it was sent."""
    root = tmp_path / "bundle"
    views = root / "server" / ed.WEBVIEWS
    views.mkdir(parents=True)
    (views / "index.html").write_text("view")
    (root / "server/secret.txt").write_text("no")
    monkeypatch.setattr(ed, "bundle", lambda: root)
    monkeypatch.setattr(ed, "data_dir", lambda: tmp_path)

    async def run():
        e = ed.Editor(lambda: dict(DEFAULT_SETTINGS), lambda _folder: {"config": {"source": source}})
        (tmp_path / "editor").mkdir()
        e.atlas, e.private = "http://127.0.0.1:1", Path(tempfile.mkdtemp(prefix="atlas-"))

        async def behind(r, w):
            head = await r.readuntil(b"\r\n\r\n")
            if head.startswith(b"GET /?"):
                w.write(ed.answer("200 OK", page().encode(), "text/html", {"Content-Security-Policy": POLICY, "Set-Cookie": "a=b"}))
            else:
                w.write(ed.answer("200 OK", head))
            await w.drain()
            w.close()
        up = await asyncio.start_unix_server(behind, str(e.sock))
        a, b = ed.bind(0), ed.bind(0)
        e.port, e.view_port = a.getsockname()[1], b.getsockname()[1]
        e.doors = [await asyncio.start_server(e._editor_door, sock=a), await asyncio.start_server(e._view_door, sock=b)]
        try:
            await check(e)
        finally:
            await e.stop()
            up.close()
    asyncio.run(run())


def test_only_atlas_gets_through_the_editor_door(tmp_path, monkeypatch):
    async def check(e):
        good = f"/{e.secret}/file.js"
        code, _, body = await ask(e.port, good, "Cookie: session=1", "X-Kept: yes")
        assert code == 200 and body.startswith(b"GET /file.js HTTP/1.1") and b"X-Kept: yes" in body and b"ookie" not in body
        for path, extra, host in [("/", (), None), ("/file.js", (), None), (f"/{'x' * 43}/file.js", (), None), (f"/{e.view_secret}/file.js", (), None),
                                  (good, (), f"evil.example:{e.port}"), (good, (), f"localhost:{e.port}"), (good, ("Host: 127.0.0.1",), None),
                                  (good, ("Origin: http://127.0.0.1:3000",), None), (good, ("Origin: null",), None), (good, (f"Origin: http://127.0.0.1:{e.view_port}",), None)]:
            assert (await ask(e.port, path, *extra, host=host))[0] == 403, (path, extra, host)
        assert (await ask(e.port, good, f"Origin: http://127.0.0.1:{e.port}"))[0] == 200
        assert (await ask(e.port, good, " folded: x"))[0] == 502
    with_doors(tmp_path, monkeypatch, check)


def test_nothing_can_follow_a_checked_request(tmp_path, monkeypatch):
    async def check(e):
        _, _, body = await ask(e.port, f"/{e.secret}/a", "Connection: keep-alive")
        assert b"Connection: close" in body and b"keep-alive" not in body
    with_doors(tmp_path, monkeypatch, check)


def test_the_page_is_set_up_for_atlas(tmp_path, monkeypatch):
    async def check(e):
        code, head, body = await ask(e.port, f"/{e.secret}/?folder=/x")
        c = config_of(body.decode())
        assert code == 200 and "set-cookie" not in head.lower()
        assert "frame-ancestors http://127.0.0.1:1;" in head and f"frame-src 'self' http://127.0.0.1:{e.view_port}" in head
        assert c["webviewEndpoint"] == f"http://127.0.0.1:{e.view_port}/{e.view_secret}" and c["enableWorkspaceTrust"] is True
        assert c["configurationDefaults"]["telemetry.telemetryLevel"] == "off" and c["configurationDefaults"]["extensions.autoUpdate"] is False
        assert "updateEndpoint" not in c["productConfiguration"] and c["productConfiguration"]["nameShort"] == "Atlas IDE"
        assert b"__ATLAS__" not in body and body.index(b"<style>") < body.index(b"boot()")
    with_doors(tmp_path, monkeypatch, check)


def test_only_folders_atlas_made_skip_the_trust_question(tmp_path, monkeypatch):
    async def check(e):
        _, _, body = await ask(e.port, f"/{e.secret}/?folder=/x")
        assert config_of(body.decode())["enableWorkspaceTrust"] is False
    with_doors(tmp_path, monkeypatch, check, source="agent")


def test_the_plugin_page_door_only_has_its_own_files(tmp_path, monkeypatch):
    async def check(e):
        code, head, body = await ask(e.view_port, f"/{e.view_secret}/index.html?id=1")
        assert code == 200 and body == b"view" and f"frame-ancestors http://127.0.0.1:1 http://127.0.0.1:{e.port}" in head
        up = "../" * (ed.WEBVIEWS.count("/") + 1)
        for path in ["/index.html", f"/{e.secret}/index.html", f"/{e.view_secret}/{up}secret.txt", f"/{e.view_secret}//etc/passwd", f"/{e.view_secret}/nope"]:
            assert (await ask(e.view_port, path))[0] == 404, path
        assert (await ask(e.view_port, f"/{e.view_secret}/index.html", method="POST"))[0] == 404
    with_doors(tmp_path, monkeypatch, check)


def test_an_unknown_editor_build_is_refused():
    with pytest.raises(ed.EditorError):
        ed.rewrite_page("<html></html>", config={}, bridge="")


# ---------------------------------------------------------------- the plugin's own line to Atlas

@pytest.fixture
def client(tmp_path):
    from atlas import api
    with TestClient(api.create_app("tok", tmp_path / "a.db"), headers={"x-atlas-token": "tok"}) as c:
        c.S = api.S
        root = tmp_path / "app"
        root.mkdir()
        (root / "a.txt").write_text("one\n")
        c.root, c.pid = root, c.post("/api/projects", json={"path": str(root)}).json()["id"]
        yield c


def until(ws, **want):
    for _ in range(20):
        m = ws.receive_json()
        if all(m.get(k) == v for k, v in want.items()):
            return m
    raise AssertionError(want)


@pytest.mark.parametrize("hello", [{}, {"key": "wrong"}, {"key": "tok"}, {"folder": "/"}, {"t": "state"}])
def test_the_link_needs_its_key_and_a_known_project(client, hello):
    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect("/api/ide/editor/link") as ws:
            ws.send_json({"t": "hello", **({"key": client.S.ide.editor.key, "folder": str(client.root)} if hello else {}), **hello})
            ws.receive_json()


def test_web_pages_cannot_use_the_link(client):
    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect("/api/ide/editor/link", headers={"origin": "http://127.0.0.1:3000"}):
            pass


def test_the_link_key_opens_nothing_else(client):
    assert client.get("/api/projects", headers={"x-atlas-token": client.S.ide.editor.key}).status_code == 401


def test_link_records_saves_and_opens_files(client):
    base = f"/api/ide/{client.pid}"
    assert client.post(base + "/editor/tell", json={"open": "a.txt"}).json() == {"ok": False}
    with client.websocket_connect("/api/ide/editor/link") as ws:
        ws.send_json({"t": "hello", "key": client.S.ide.editor.key, "folder": str(client.root)})
        until(ws, t="reviews")
        assert client.post(base + "/editor/tell", json={"open": "a.txt", "line": 3}).json() == {"ok": True}
        assert until(ws, t="open")["path"] == "a.txt"
        assert client.post(base + "/editor/tell", json={"open": "../../etc/passwd"}).status_code == 403
        client.get(base + "/moves")   # what the window shows first, and what later edits are compared with
        (client.root / "a.txt").write_text("two\n")
        ws.send_json({"t": "wrote", "what": "save", "paths": ["a.txt"]})
        ws.send_json({"t": "review", "id": 7, "action": "undo", "path": "../b"})
        assert until(ws, id=7)["error"]
        assert any(m["label"] == "Edited a.txt" for m in client.get(base + "/moves").json()["moves"])


def test_turning_plugins_off_stops_the_editor(client, monkeypatch):
    stopped = []

    async def stop():
        stopped.append(1)
    monkeypatch.setattr(client.S.ide.editor, "stop", stop)
    client.put("/api/settings", json={"ide.font_size": 14, "ide.plugins": True})
    assert not stopped
    client.put("/api/settings", json={"ide.plugins": False})
    assert stopped


# ---------------------------------------------------------------- the real thing

@pytest.mark.skipif(not shutil.which("node"), reason="needs Node")
def test_changed_lines_add_up():
    js = """const { hunks } = require(process.argv[1]); let bad = 0;
    for (let i = 0; i < 3000; i++) { const pick = () => Array.from({ length: Math.random() * 12 | 0 }, () => 'abcd'[Math.random() * 4 | 0]);
      const a = pick(), b = pick(), out = [...a]; for (const h of hunks(a, b).reverse()) out.splice(h.oldStart, h.oldEnd - h.oldStart, ...b.slice(h.newStart, h.newEnd));
      if (out.join() !== b.join()) bad++; } console.log(bad)"""
    assert subprocess.run(["node", "-e", js, str(EXT / "hunks.js")], capture_output=True, text=True, check=True).stdout.strip() == "0"


@pytest.mark.skipif(not ed.bundle(), reason="needs scripts/get_editor.sh")
def test_the_real_editor_starts_serves_and_stops(tmp_path, monkeypatch):
    monkeypatch.setattr(ed, "data_dir", lambda: tmp_path)

    async def run():
        e = ed.Editor(lambda: dict(DEFAULT_SETTINGS), lambda _f: None)
        url = await e.open(str(tmp_path), "http://127.0.0.1:1")
        try:
            path = "/" + url.split("/", 3)[3]
            code, _, body = await ask(e.port, path)
            assert code == 200 and config_of(body.decode())["configurationDefaults"]["workbench.colorTheme"] == "Atlas"
            script = re.search(rf"/{re.escape(e.secret)}/[^\"' ]+workbench\.js", body.decode())
            if script:
                assert (await ask(e.port, script.group(0)))[0] == 200
            assert (await ask(e.view_port, f"/{e.view_secret}/index.html"))[0] == 200
            assert not (e.private.stat().st_mode & 0o077) and not ((tmp_path / "editor/data/User/globalStorage/atlas.ide/link.json").stat().st_mode & 0o077)
            private, proc = e.private, e.proc
        finally:
            await e.stop()
        assert proc.returncode is not None and not private.exists()
    asyncio.run(run())
