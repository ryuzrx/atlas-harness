"""The IDE backend: history and undo, file confinement, terminal, preview, proof, live agent runs, races, new projects."""
from __future__ import annotations

import json
import os
import subprocess
import sys
import time
from pathlib import Path

import pytest
from conftest import script_provider_cls
from fastapi.testclient import TestClient

from atlas.db import DB, new_id, now
from atlas.events import EventBus
from atlas.ide import files as fs
from atlas.ide.history import History, HistoryError
from atlas.ide.proof import clean_steps, find_browser
from atlas.ide.runner import detect, inject, local_target
from atlas.ide.service import folder_name, new_folder
from atlas.security import PermissionDenied

needs_browser = pytest.mark.skipif(not find_browser(), reason="needs a Chromium browser")

PAGE = """<!doctype html><html><head><title>Counter</title></head><body><h1>Counter</h1><p id="n">0 clicks</p>
<button id="add" onclick="document.getElementById('n').textContent='1 click'">Add one</button></body></html>"""
BROKEN = PAGE.replace("document.getElementById('n').textContent='1 click'", "nope()")


@pytest.fixture
def world(tmp_path):
    root = tmp_path / "app"
    root.mkdir()
    (root / "a.txt").write_text("one\ntwo\nthree\nfour\nfive\nsix\nseven\n")
    (root / "b.txt").write_text("bee\n")
    db = DB(tmp_path / "t.db")
    p = db.insert("projects", {"id": new_id("proj"), "name": "app", "path": str(root), "created_at": now()})
    h = History(db, EventBus(db))
    h.record(p, "you")
    return h, p, root


# ---------------------------------------------------------------- time machine

def test_undo_brings_back_a_deleted_file_and_can_be_undone(world):
    h, p, root = world
    (root / "b.txt").unlink()
    m = h.record(p, "ai", kind="command", label="Ran rm")
    assert (m["kind"], m["label"]) == ("delete", "Deleted b.txt")
    out = h.undo(p, m["id"])
    assert (root / "b.txt").read_text() == "bee\n" and out["files"] == ["b.txt"]
    assert h.db.get("moves", m["id"])["undone"] == 1
    h.undo(p, out["move"]["id"])
    assert not (root / "b.txt").exists()
    assert h.db.get("moves", m["id"])["undone"] == 0


def test_undoing_one_move_keeps_later_work(world):
    h, p, root = world
    f = root / "a.txt"
    f.write_text(f.read_text().replace("one", "ONE"))
    first = h.record(p, "ai")
    f.write_text(f.read_text().replace("seven", "SEVEN"))
    h.record(p, "you")
    out = h.undo(p, first["id"])
    assert not out["conflicts"] and f.read_text().startswith("one\n") and f.read_text().endswith("SEVEN\n")


def test_overlapping_undo_is_reported_and_touches_nothing(world):
    h, p, root = world
    f = root / "a.txt"
    f.write_text("x\n")
    first = h.record(p, "ai")
    f.write_text("y\n")
    h.record(p, "you")
    out = h.undo(p, first["id"])
    assert out["conflicts"] == ["a.txt"] and out["files"] == [] and f.read_text() == "y\n"


def test_going_back_to_a_moment_restores_everything_since(world):
    h, p, root = world
    (root / "sub").mkdir()
    (root / "sub" / "new.txt").write_text("n")
    m = h.record(p, "ai")
    (root / "a.txt").unlink()
    h.record(p, "ai")
    (root / "b.txt").write_text("not saved to history yet\n")
    h.undo(p, m["id"], "from")
    assert (root / "a.txt").exists() and (root / "b.txt").read_text() == "bee\n" and not (root / "sub").exists()


def test_history_never_copies_secrets_or_touches_the_projects_git(world, data_dir):
    h, p, root = world
    subprocess.run(["git", "init", "-q"], cwd=root, check=True)
    before = sorted(x.name for x in (root / ".git").iterdir())
    (root / ".env").write_text("TOKEN=hunter2")
    (root / "node_modules").mkdir()
    (root / "node_modules" / "x.js").write_text("x")
    (root / "c.txt").write_text("sea")
    m = h.record(p, "ai")
    assert [f["path"] for f in m["files"]] == ["c.txt"]
    assert sorted(x.name for x in (root / ".git").iterdir()) == before
    store = data_dir / "history" / f"{p['id']}.git"
    assert store.stat().st_mode & 0o077 == 0


def test_undo_cannot_write_through_a_symlinked_folder(world, tmp_path):
    h, p, root = world
    (root / "sub").mkdir()
    (root / "sub" / "f.txt").write_text("inside")
    h.record(p, "you")
    (root / "sub" / "f.txt").unlink()
    m = h.record(p, "ai")
    (root / "sub").rmdir()
    outside = tmp_path / "outside"
    outside.mkdir()
    (root / "sub").symlink_to(outside)
    with pytest.raises((PermissionDenied, HistoryError, OSError)):
        h.undo(p, m["id"])
    assert list(outside.iterdir()) == []


def test_keep_and_undo_of_ai_changes(world):
    h, p, root = world
    f = root / "a.txt"
    original = f.read_text()
    f.write_text("changed\n")
    (root / "new.txt").write_text("hi")
    h.record(p, "ai")
    assert {r["path"] for r in h.reviews(p["id"])} == {"a.txt", "new.txt"}
    assert h.review_base(p["id"], "a.txt")["text"] == original
    h.keep(p, "a.txt")
    h.discard(p, "new.txt")
    assert f.read_text() == "changed\n" and not (root / "new.txt").exists() and h.reviews(p["id"]) == []


def test_your_own_edits_never_ask_for_review(world):
    h, p, root = world
    (root / "a.txt").write_text("mine")
    h.record(p, "you")
    assert h.reviews(p["id"]) == []


# ---------------------------------------------------------------- files

def test_files_stay_inside_the_project(tmp_path):
    root = tmp_path / "p"
    root.mkdir()
    (tmp_path / "secret.txt").write_text("s")
    (root / "link").symlink_to(tmp_path)
    for bad in ("../secret.txt", str(tmp_path / "secret.txt"), "link/secret.txt", ".git/config", ".env"):
        with pytest.raises(PermissionDenied):
            fs.read(root, bad)
        with pytest.raises((PermissionDenied, FileNotFoundError)):
            fs.write(root, bad, "x", None)
        with pytest.raises((PermissionDenied, FileNotFoundError)):
            fs.delete(root, bad)
    (root / "a").write_text("a")
    with pytest.raises(PermissionDenied):
        fs.rename(root, "a", "../a")
    fs.delete(root, "link")  # removes the link, not what it points at
    assert (tmp_path / "secret.txt").exists()
    with pytest.raises(PermissionDenied):
        fs.delete(root, ".")


def test_saving_over_a_newer_file_is_refused(tmp_path):
    (tmp_path / "a.sh").write_text("1")
    os.chmod(tmp_path / "a.sh", 0o755)
    v = fs.read(tmp_path, "a.sh")["version"]
    v2 = fs.write(tmp_path, "a.sh", "2", v)
    assert (tmp_path / "a.sh").stat().st_mode & 0o777 == 0o755
    with pytest.raises(fs.Stale):
        fs.write(tmp_path, "a.sh", "3", v)
    with pytest.raises(fs.Stale):
        fs.write(tmp_path, "a.sh", "3", None)
    assert fs.read(tmp_path, "a.sh")["version"] == v2


def test_problems_and_search_and_locate(tmp_path):
    (tmp_path / "x.py").write_text("def f(:\n  pass\n")
    (tmp_path / "index.html").write_text('<div>\n<button id="go" class="primary big">Start now</button>\n</div>')
    (tmp_path / "s.css").write_text("body{}\n.primary { color: red }\n")
    assert fs.problems(tmp_path, "x.py")[0]["line"] == 1
    names = ["x.py", "index.html", "s.css"]
    assert fs.search(tmp_path, names, "START")[0]["hits"][0]["line"] == 2
    found = fs.locate(tmp_path, names, {"tag": "button", "id": "go", "classes": ["primary", "big"], "text": "Start now"})
    assert (found[0]["path"], found[0]["line"]) == ("index.html", 2)
    assert any(f["path"] == "s.css" and f["line"] == 2 for f in found)


# ---------------------------------------------------------------- running

def test_detect_and_targets(tmp_path):
    assert detect(tmp_path)["command"] == "" and detect(tmp_path)["static"] is None
    (tmp_path / "index.html").write_text("x")
    assert detect(tmp_path)["static"] == "."
    (tmp_path / "package.json").write_text(json.dumps({"scripts": {"dev": "vite", "test": "vitest"}, "devDependencies": {"vite": "1"}}))
    assert detect(tmp_path)["command"] == "npm install && npm run dev"
    assert local_target("http://0.0.0.0:3000/x") == "http://127.0.0.1:3000"
    for bad in ("http://example.com:80/", "http://169.254.169.254/", "http://localhost.evil.com/", "file:///etc/passwd"):
        assert local_target(bad) is None
    assert inject(b"<!doctype html><html><head><title>").startswith(b"<!doctype html><html><head><script")


def test_new_folder_names(tmp_path):
    assert folder_name("make me a simple habit tracker app with streaks pls") == "habit-tracker-streaks-pls"
    assert folder_name("../../etc") == "etc" and folder_name("???") == "new-project"
    a, b = new_folder(str(tmp_path), "x"), new_folder(str(tmp_path), "x")
    assert a.name == "x" and b.name == "x-2"


def test_plans_are_limited_to_known_steps():
    assert clean_steps([{"do": "eval", "text": "1"}, {"do": "click"}, {"do": "open", "path": "http://evil"}, "x", {"do": "click", "target": "Go", "js": "1"}]) == \
        [{"do": "click", "target": "Go"}]


# ---------------------------------------------------------------- through the API

@pytest.fixture
def client(tmp_path, monkeypatch):
    from atlas import api
    with TestClient(api.create_app("tok", tmp_path / "a.db"), headers={"x-atlas-token": "tok"}) as c:
        c.S = api.S
        yield c


def add(client, root):
    return client.post("/api/projects", json={"path": str(root)}).json()["id"]


def use_script(client, script, pid="scr"):
    cls = script_provider_cls(script)
    client.S.db.insert("providers", {"id": pid, "kind": "scripted", "name": pid, "created_at": now(), "updated_at": now()})
    client.S.router.providers[pid] = cls({"id": pid, "kind": "scripted", "name": pid, "base_url": None, "config": {}})
    import asyncio
    client.S.router.semaphores[pid] = client.portal.call(asyncio.Semaphore, 4)  # on its loop: Python 3.9 ties it to one


def until(fn, seconds=60):
    end = time.time() + seconds
    while time.time() < end:
        v = fn()
        if v:
            return v
        time.sleep(0.1)
    raise AssertionError("timed out")


def chat(client, pid, text, **cfg):
    conv = client.post("/api/conversations", json={"config": {"mode": "model", "provider_id": "scr", "model": "m", "project_id": pid, "ide": True, **cfg}}).json()
    r = client.post(f"/api/conversations/{conv['id']}/messages", json={"content": text})
    assert r.status_code == 200, r.text
    return lambda: next((m for m in client.get(f"/api/conversations/{conv['id']}").json()["messages"]
                         if m["role"] == "assistant" and m["status"] not in ("running", "streaming")), None)


def test_every_ide_route_needs_the_token(client, repo):
    pid = add(client, repo)
    for method, path in (("get", f"/api/ide/{pid}/files"), ("post", f"/api/ide/{pid}/undo"), ("post", "/api/ide/new"), ("post", f"/api/ide/{pid}/run")):
        assert getattr(client, method)(path, headers={"x-atlas-token": "no"}).status_code == 401
    from starlette.websockets import WebSocketDisconnect
    for url, headers in ((f"/api/ide/{pid}/terminal?token=no", {}), (f"/api/ide/{pid}/terminal?token=tok", {"origin": "http://127.0.0.1:9999"})):
        with pytest.raises(WebSocketDisconnect):
            with client.websocket_connect(url, headers=headers) as ws:
                ws.receive_text()


def test_save_moves_and_undo_over_http(client, repo):
    pid = add(client, repo)
    f = client.get(f"/api/ide/{pid}/file", params={"path": "calc.py"}).json()
    r = client.put(f"/api/ide/{pid}/file", json={"path": "calc.py", "content": f["content"].replace("-", "+"), "version": f["version"]})
    assert r.status_code == 200
    assert client.put(f"/api/ide/{pid}/file", json={"path": "calc.py", "content": "x", "version": f["version"]}).status_code == 409
    move = client.get(f"/api/ide/{pid}/moves").json()["moves"][-1]
    assert move["label"] == "Edited calc.py" and move["source"] == "you"
    assert client.post(f"/api/ide/{pid}/undo", json={"move": move["id"]}).status_code == 200
    assert "a - b" in (repo / "calc.py").read_text()
    assert client.get(f"/api/ide/{pid}/file", params={"path": "../x"}).status_code == 403


def test_terminal_runs_a_shell_and_rm_can_be_undone(client, repo, monkeypatch):
    monkeypatch.setenv("ATLAS_TOKEN", "do-not-leak")
    pid = add(client, repo)
    with client.websocket_connect(f"/api/ide/{pid}/terminal?token=tok") as ws:
        ws.send_text(json.dumps({"cols": 90, "rows": 20}))
        time.sleep(0.8)
        ws.send_bytes(b"rm README.md; echo tok=[$ATLAS_TOKEN] $((40+2)); stty size\r")
        out = b""
        end = time.time() + 15
        while b"20 90" not in out and time.time() < end:
            m = ws.receive()
            out += m.get("bytes") or b""
        assert b"tok=[] 42" in out
        until(lambda: any(f["path"] == "README.md" for m in client.S.db.q("SELECT * FROM moves") for f in m["files"]), 10)
    move = next(m for m in client.S.db.q("SELECT * FROM moves") if any(f["path"] == "README.md" for f in m["files"]))
    client.post(f"/api/ide/{pid}/undo", json={"move": move["id"]})
    assert (repo / "README.md").read_text() == "# sample\n"


def test_ai_works_on_the_open_project_and_every_step_is_on_the_timeline(client, repo):
    use_script(client, {"Atlas IDE": [["read_file", {"path": "calc.py"}], ["edit_file", {"path": "calc.py", "old_text": "a - b", "new_text": "a + b"}],
                                      ["run_command", {"command": "rm README.md"}], ["finish", {"summary": "Fixed add."}]]})
    pid = add(client, repo)
    m = until(chat(client, pid, "add is wrong", prove=False))
    assert m["status"] == "done", m
    assert "a + b" in (repo / "calc.py").read_text()  # in place, not in a hidden worktree
    data = client.get(f"/api/ide/{pid}/moves").json()
    assert [x["label"] for x in data["moves"] if x["source"] == "ai"] == ["Read calc.py", "Edited calc.py", "Deleted README.md"]
    assert {r["path"] for r in data["reviews"]} == {"calc.py", "README.md"}
    client.post(f"/api/ide/{pid}/review", json={"action": "undo", "path": "README.md"})
    assert (repo / "README.md").exists()


def test_another_ai_takes_over_when_the_first_drops_out(client, repo):
    from atlas.providers import ProviderError
    use_script(client, {}, "scr")
    use_script(client, {"Atlas IDE": [["write_file", {"path": "x.txt", "content": "x"}], ["finish", {"summary": "Finished it."}]]}, "two")

    async def limit(*a, **k):
        raise ProviderError("usage limit reached", retryable=False)
    client.S.router.providers["scr"].chat = limit
    pid = add(client, repo)
    m = until(chat(client, pid, "make x", prove=False, backup={"provider_id": "two", "model": "m"}))
    assert m["status"] == "done" and "Finished it." in m["content"] and (repo / "x.txt").exists()
    assert client.S.db.one("SELECT 1 FROM events WHERE type='handoff'")


@needs_browser
def test_preview_is_isolated_and_proof_tells_works_from_broke(client, tmp_path):
    import httpx
    root = tmp_path / "web"
    root.mkdir()
    (root / "index.html").write_text(PAGE)
    (root / ".env").write_text("K=1")
    pid = add(client, root)
    url = client.post(f"/api/ide/{pid}/run").json()["url"]
    assert "/__atlas/point.js" in httpx.get(url).text
    assert httpx.get(url + "/.env").status_code == 404 and httpx.get(url + "/..%2f..%2fetc/passwd").status_code == 404
    assert httpx.get(url, headers={"host": "evil.com"}).status_code == 403

    plan = json.dumps({"title": "Counting works", "steps": [{"do": "click", "target": "Add one"}, {"do": "expect", "text": "1 click"}]})
    use_script(client, {"UI checks": [plan]})
    client.post(f"/api/ide/{pid}/prove", json={"ask": "counting", "provider_id": "scr", "model": "m"})
    done = lambda: next((p for p in client.get(f"/api/ide/{pid}/proofs").json() if p["status"] != "running"), None)  # noqa: E731
    p = until(done)
    assert (p["status"], p["title"]) == ("works", "Counting works"), p
    full = client.get(f"/api/ide/proofs/{p['id']}/one").json()
    assert len(full["data"]["frames"]) >= 2 and [s["ok"] for s in full["data"]["steps"]] == [True] * 3
    assert client.get(f"/api/ide/proofs/{p['id']}/0.jpg").content[:2] == b"\xff\xd8"

    (root / "index.html").write_text(BROKEN)
    until(lambda: f"prove:{pid}" not in client.S.ide.jobs)
    client.post(f"/api/ide/{pid}/prove", json={"replay": p["id"]})
    p2 = until(lambda: next((x for x in client.get(f"/api/ide/{pid}/proofs").json() if x["status"] == "broke"), None))
    assert "nope is not defined" in p2["data"]["reason"]


@needs_browser
def test_ai_is_not_done_until_the_proof_passes(client, tmp_path):
    root = tmp_path / "web"
    root.mkdir()
    (root / "index.html").write_text("<h1>Counter</h1>")
    plan = json.dumps({"title": "Counting works", "steps": [{"do": "click", "target": "Add one"}, {"do": "expect", "text": "1 click"}]})
    use_script(client, {"UI checks": [plan, plan], "Atlas IDE": [
        ["write_file", {"path": "index.html", "content": BROKEN}], ["finish", {"summary": "It works!"}],
        ["write_file", {"path": "index.html", "content": PAGE}], ["finish", {"summary": "Fixed the button."}]]})
    pid = add(client, root)
    m = until(chat(client, pid, "add a counter button"), 90)
    assert m["status"] == "done" and m["content"] == "Fixed the button."
    assert [p["status"] for p in client.get(f"/api/ide/{pid}/proofs").json()] == ["works", "broke"]


def test_race_keeps_one_version_and_leaves_the_project_alone_until_then(client, repo):
    use_script(client, {"Atlas Assistant": [["write_file", {"path": "one.txt", "content": "1"}], ["finish", {"summary": "one"}]]}, "scr")
    use_script(client, {"Atlas Assistant": [["write_file", {"path": "two.txt", "content": "2"}], ["finish", {"summary": "two"}]]}, "two")
    pid = add(client, repo)
    (repo / "draft.txt").write_text("not committed")
    race = client.post(f"/api/ide/{pid}/races", json={"prompt": "write it", "prove": False, "models": [
        {"provider_id": "scr", "model": "m"}, {"provider_id": "two", "model": "m"}]}).json()
    row = until(lambda: next((r for r in client.get(f"/api/ide/{pid}/races").json() if r["status"] == "ready"), None))
    assert [f["path"] for f in row["data"]["sides"]["a"]["files"]] == ["one.txt"]
    assert not (repo / "one.txt").exists() and not (repo / "two.txt").exists()
    r = client.post(f"/api/ide/{pid}/races/{race['id']}/finish", json={"keep": "b"})
    assert r.status_code == 200, r.text
    assert (repo / "two.txt").read_text() == "2" and not (repo / "one.txt").exists() and (repo / "draft.txt").exists()
    assert not (client.S.ide.race_folder(race["id"], "a")).exists()


def test_a_new_project_from_one_sentence(client, tmp_path):
    client.S.db.set_setting("projects.home", str(tmp_path / "home"))
    use_script(client, {"Atlas IDE": [["write_file", {"path": "index.html", "content": PAGE}], ["finish", {"summary": "Made it."}]]})
    out = client.post("/api/ide/new", json={"prompt": "make me a click counter", "provider_id": "scr", "model": "m", "prove": False}).json()
    root = tmp_path / "home" / "click-counter"
    assert out["project"]["path"] == str(root) and (root / ".git").is_dir()
    until(lambda: (root / "index.html").exists())
    msgs = until(lambda: [m for m in client.get(f"/api/conversations/{out['conversation']}").json()["messages"] if m["status"] == "done" and m["role"] == "assistant"])
    assert msgs[0]["content"] == "Made it."
    assert client.post("/api/ide/new", json={"prompt": "", "provider_id": "scr", "model": "m"}).status_code == 400


def test_git_commit_from_the_ide(client, repo):
    subprocess.run(["git", "config", "user.name", "t"], cwd=repo, check=True)
    subprocess.run(["git", "config", "user.email", "t@t"], cwd=repo, check=True)
    pid = add(client, repo)
    (repo / "calc.py").write_text("x = 1\n")
    (repo / "other.py").write_text("y = 1\n")
    assert "a - b" in client.get(f"/api/ide/{pid}/committed", params={"path": "calc.py"}).json()["content"]
    r = client.post(f"/api/ide/{pid}/commit", json={"message": "Change calc", "paths": ["calc.py"]})
    assert r.status_code == 200, r.text
    left = client.get(f"/api/projects/{pid}/git").json()
    assert [d["path"] for d in left["dirty"]] == ["other.py"] and left["log"][0]["subject"] == "Change calc"


_ = sys, Path


def test_a_page_that_goes_away_lets_go_of_the_event_socket(client):
    """A quiet page that closed used to hold the socket, so Atlas could not quit."""
    from atlas import api
    before = len(api.S.bus.subscribers)
    with client.websocket_connect("/api/ws?token=tok"):
        assert len(api.S.bus.subscribers) == before + 1
    deadline = time.time() + 5
    while len(api.S.bus.subscribers) > before and time.time() < deadline:
        time.sleep(0.05)
    assert len(api.S.bus.subscribers) == before


# ---- settings: each one shown in Atlas IDE has to change something ------------------------------------

def put(client, **values):
    r = client.put("/api/settings", json={k.replace("__", "."): v for k, v in values.items()})
    assert r.status_code == 200, r.text


def rm_script(cmd):
    return {"General": [["run_command", {"command": cmd}], ["finish", {"summary": "ok"}]], "Atlas": [["run_command", {"command": cmd}], ["finish", {"summary": "ok"}]]}


@pytest.mark.parametrize("how,asks,ran", [("auto", False, True), ("ask", True, True), ("list", False, False)])
def test_setting_commands(client, repo, how, asks, ran):
    put(client, ide__commands=how)
    pid = add(client, repo)
    use_script(client, rm_script("touch made.txt"))
    done = chat(client, pid, "make a file", prove=False)
    asked = 0

    def step():
        nonlocal asked
        for a in client.get("/api/approvals").json():
            if a["status"] == "pending":
                asked += 1
                client.post(f"/api/approvals/{a['id']}", json={"approved": True})
        return done()
    until(step)
    assert (bool(asked), (repo / "made.txt").exists()) == (asks, ran)


def cli(client, repo, how, race=False):
    """What a CLI agent such as Claude Code is allowed to do, without starting one."""
    got, asked = {}, []
    orch = client.S.orch

    class Fake:
        kind, name = "claude_code", "Claude Code"

        async def run_agent(self, **kw):
            got.update(kw["permissions"])
            return {"text": "ok"}

    async def approval(*a, **k):
        asked.append(a[2])
        return True
    orch._approval = approval
    task = {"id": "t-cli", "title": "x", "config": {"ide": True, "auto_approve": how == "auto", **({"race": {"id": "r"}} if race else {})}}
    row = {"id": "t-cli", "title": "x", "status": "running", "config": task["config"], "created_at": now(), "updated_at": now()}
    client.S.db.insert("tasks", row)
    settings = {**client.S.db.settings(), "permissions.command_policy": {"auto": "auto", "ask": "allowlist" if race else "ask", "list": "allowlist"}[how]}

    async def emit(*a, **k):
        return None
    agent = {"id": "a", "name": "x", "model": "m", "provider_id": None, "config": {}}
    client.portal.call(lambda: orch._run_cli(task, agent, Fake(), "p", "s", repo, ["read", "write", "shell"], settings, emit))
    return bool(asked), got["bash_any"]


@pytest.mark.parametrize("how,want", [("auto", (False, True)), ("ask", (True, False)), ("list", (False, False))])
def test_setting_commands_for_claude_and_codex(client, repo, how, want):
    assert cli(client, repo, how) == want


def test_a_race_never_waits_for_an_answer(client, repo):
    assert cli(client, repo, "ask", race=True) == (False, False)


def test_settings_for_local_models(client):
    client.S.db.x("DELETE FROM providers")
    for i, url in (("a", "http://127.0.0.1:11434"), ("b", "http://10.0.0.9:11434")):
        client.S.db.insert("providers", {"id": i, "kind": "ollama", "name": i, "base_url": url, "created_at": now(), "updated_at": now()})
    put(client, models__keep_alive="1h", models__ollama_url="http://127.0.0.1:9999")
    live = client.S.router.providers
    assert live["a"].keep_alive == "1h" and live["a"].base_url == "http://127.0.0.1:9999"
    assert live["b"].base_url == "http://10.0.0.9:11434"   # someone else's address is left alone
    put(client, models__keep_alive="-1")
    assert client.S.router.providers["a"].keep_alive == -1


def test_settings_for_style_and_memory_follow_unless_changed_by_hand(client):
    def make():
        return client.S.chat._assistant_agent({"provider_id": "p", "model": "m"})
    make()
    put(client, agents__default_temperature=0.8, agents__default_context_budget=32000)
    a = make()
    assert a["params"]["temperature"] == 0.8 and a["config"]["context_budget"] == 32000
    client.S.db.update("agents", a["id"], {"params": {"temperature": 0.33}})
    put(client, agents__default_temperature=0.1)
    assert make()["params"]["temperature"] == 0.33


def test_a_finished_change_sends_a_notification(client, repo):
    pid, sent = add(client, repo), []
    real = client.S.bus.broadcast
    client.S.bus.broadcast = lambda m: (sent.append(m), real(m))[1]
    use_script(client, {"Atlas": [["finish", {"summary": "ok"}]]})
    until(chat(client, pid, "say hi", prove=False))
    until(lambda: [m for m in sent if m.get("kind") == "notify" and m["title"] == "Done"])
