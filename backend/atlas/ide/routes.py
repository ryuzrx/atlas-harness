"""HTTP and WebSocket routes for the IDE. Mounted inside the token-protected API."""
from __future__ import annotations

import asyncio
import hmac
import re
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional
from urllib.parse import urlsplit

from fastapi import APIRouter, Body, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse

from .. import gitops
from ..chat import ChatError
from ..db import new_id, now
from ..security import PermissionDenied, classify_command, resolve_in_workspace
from . import files as fs
from . import terminal
from .editor import EditorError, Link, bundle
from .history import HistoryError
from .proof import Prover, find_browser
from .runner import RunError, run_config
from .service import NEW_PROJECT, folder_name, new_folder

ERRORS = {PermissionDenied: 403, FileNotFoundError: 404, fs.Stale: 409, fs.FileError: 400, HistoryError: 409, RunError: 409, EditorError: 409,
          gitops.GitError: 409, OSError: 400}


def build(S: Any, token: str, must: Callable[[str, str], Dict[str, Any]]) -> APIRouter:
    r = APIRouter(prefix="/api/ide")

    def project(pid: str) -> Dict[str, Any]:
        p = must("projects", pid)
        if not Path(p["path"]).is_dir():
            raise HTTPException(410, "This project's folder has moved or been deleted.")
        return p

    async def call(fn: Callable[..., Any], *a: Any, **k: Any) -> Any:
        """Run file and Git work off the event loop and turn known failures into plain answers."""
        try:
            return await asyncio.to_thread(lambda: fn(*a, **k))
        except tuple(ERRORS) as e:
            raise HTTPException(next(c for t, c in ERRORS.items() if isinstance(e, t)), str(e) or "That didn't work.")

    def idle(pid: str) -> None:
        if S.ide.busy(pid):
            raise HTTPException(409, "An AI is still working in this project. Stop it first.")

    # ------------------------------------------------------------ a new project from one sentence
    @r.post("/new")
    async def new_project(body: Dict[str, Any] = Body(...)):
        """Make the folder, add the project and start building, all from what the user typed."""
        ask = str(body.get("prompt") or "").strip()
        if not ask:
            raise HTTPException(400, "Say what you want to make.")
        if body.get("provider_id") not in S.router.providers or not body.get("model"):
            raise HTTPException(400, "Pick an AI first.")
        try:
            path = await call(new_folder, str(S.db.setting("projects.home") or ""), folder_name(str(body.get("name") or ask)))
        except ValueError as e:
            raise HTTPException(400, str(e))
        await call(gitops.git, path, "init", "-q", "-b", "main")
        p = S.db.insert("projects", {"id": new_id("proj"), "name": path.name, "path": str(path), "workspace": "Default",
                                     "config": {"source": "agent"}, "created_at": now()})
        await call(S.ide.history.record, p, "you")
        S.db.audit("user", "project_create", {"path": str(path)})
        S.bus.changed("project", p["id"])
        conv = S.chat.create(ask, {"mode": "model", "provider_id": body["provider_id"], "model": body["model"], "project_id": p["id"],
                                   "ide": True, "prove": body.get("prove") is not False, "backup": body.get("backup"), "system": NEW_PROJECT})
        try:
            S.chat.send(conv["id"], ask)
        except ChatError as e:
            raise HTTPException(400, str(e))
        # the setup note is for the first request only
        S.chat.patch(conv["id"], {"config": {"system": ""}})
        return {"project": p, "conversation": conv["id"]}

    # ------------------------------------------------------------ files
    @r.get("/{pid}/files")
    async def names(pid: str) -> List[str]:
        p = project(pid)
        return (await call(S.ide.history.files, pid, Path(p["path"])))[:20000]

    @r.get("/{pid}/file")
    async def read(pid: str, path: str):
        p = project(pid)
        out = await call(fs.read, Path(p["path"]), path)
        out["review"] = await call(S.ide.history.review_base, pid, path)
        out["problems"] = await call(fs.problems, Path(p["path"]), path)
        return out

    def edit(p: Dict[str, Any], fn: Callable[[], Any], label: str, kind: str = "edit") -> Any:
        """One change made by the user: anything unrecorded is saved first, so nobody gets credit for it."""
        h = S.ide.history
        with h.lock(p["id"]):
            h.record(p, "ai" if S.ide.busy(p["id"]) else "you", label="Edits outside Atlas", kind="edit")
            out = fn()
            h.record(p, "you", label=label, kind=kind)
            return out

    @r.put("/{pid}/file")
    async def save(pid: str, body: Dict[str, Any] = Body(...)):
        p = project(pid)
        path, content = str(body.get("path") or ""), body.get("content")
        if not path or not isinstance(content, str):
            raise HTTPException(400, "Nothing to save.")
        root, expected = Path(p["path"]), body.get("version")
        name = Path(path).name
        v = await call(edit, p, lambda: fs.write(root, path, content, expected), f"{'Edited' if expected else 'Created'} {name}", "edit" if expected else "create")
        return {"version": v, "problems": await call(fs.problems, root, path), "review": await call(S.ide.history.review_base, pid, path)}

    @r.post("/{pid}/rename")
    async def rename(pid: str, body: Dict[str, Any] = Body(...)):
        p = project(pid)
        a, b = str(body.get("path") or ""), str(body.get("to") or "")
        await call(edit, p, lambda: fs.rename(Path(p["path"]), a, b), f"Renamed {Path(a).name} to {Path(b).name}")
        return {"ok": True}

    @r.post("/{pid}/delete")
    async def delete(pid: str, body: Dict[str, Any] = Body(...)):
        p = project(pid)
        path = str(body.get("path") or "")
        await call(edit, p, lambda: fs.delete(Path(p["path"]), path), f"Deleted {Path(path).name}", "delete")
        return {"ok": True}

    @r.get("/{pid}/search")
    async def search(pid: str, q: str, regex: bool = False, case: bool = False):
        root = Path(project(pid)["path"])
        return await call(lambda: fs.search(root, S.ide.history.files(pid, root), q, regex=regex, case=case))

    @r.post("/{pid}/locate")
    async def locate(pid: str, body: Dict[str, Any] = Body(...)):
        root = Path(project(pid)["path"])
        return await call(lambda: fs.locate(root, S.ide.history.files(pid, root), body))

    # ------------------------------------------------------------ the VS Code editor
    @r.get("/editor/ready")
    async def editor_ready():
        return {"ready": bool(bundle())}

    @r.get("/{pid}/editor")
    async def editor_state(pid: str):
        must("projects", pid)
        return S.ide.editor.state(pid)

    @r.post("/{pid}/editor/open")
    async def editor_open(pid: str, request: Request):
        p = project(pid)
        try:
            return {"url": await S.ide.editor.open(p["path"], f"http://{request.headers['host']}")}
        except (EditorError, OSError) as e:
            raise HTTPException(409, str(e))

    @r.post("/{pid}/editor/tell")
    async def editor_tell(pid: str, body: Dict[str, Any] = Body(...)):
        """Open a file, or run one of the few commands the plugin allows."""
        p = project(pid)
        if body.get("open"):
            await call(resolve_in_workspace, Path(p["path"]), str(body["open"]))
            msg: Dict[str, Any] = {"t": "open", "path": str(body["open"]), "line": body.get("line"), "preview": bool(body.get("preview"))}
        else:
            msg = {"t": "run", "command": str(body.get("run") or ""), "args": [str(x) for x in body.get("args") or []][:3]}
        return {"ok": await S.ide.editor.tell(pid, msg)}

    @r.websocket("/editor/link")
    async def editor_link(ws: WebSocket):
        """The Atlas plugin inside the editor. Its key opens this and nothing else, and it can only name projects Atlas knows."""
        ed = S.ide.editor
        if (ws.headers.get("host") or "").split(":")[0] not in ("127.0.0.1", "localhost", "testserver") or ws.headers.get("origin"):
            await ws.close(4403)   # web pages always say where they come from; the plugin doesn't
            return
        await ws.accept()
        link: Optional[Link] = None
        events = None
        try:
            hello = await asyncio.wait_for(ws.receive_json(), 10)
            row = S.db.one("SELECT * FROM projects WHERE path=?", (str(hello.get("folder") or "").rstrip("/"),))
            if hello.get("t") != "hello" or not hmac.compare_digest(str(hello.get("key") or "").encode(), ed.key.encode()) or not row:
                await ws.close(4403)
                return
            pid, root = row["id"], Path(row["path"])
            link = Link(pid, ws.send_json)
            ed.links.setdefault(pid, []).append(link)
            shown: Any = None

            async def reviews() -> None:
                nonlocal shown

                def get() -> List[Dict[str, Any]]:
                    out = []
                    for x in S.ide.history.reviews(pid)[:500]:
                        base = S.ide.history.review_base(pid, x["path"])
                        if base:
                            out.append({"path": x["path"], **base})
                    return out
                items = await asyncio.to_thread(get)
                if items != shown:
                    shown = items
                    await ws.send_json({"t": "reviews", "items": items})

            async def watch() -> None:
                q = S.bus.subscribe()
                try:
                    await reviews()
                    while True:
                        m = await q.get()
                        if m.get("kind") == "changed" and m.get("entity") == "move" and m.get("id") in (pid, None):
                            await reviews()
                finally:
                    S.bus.unsubscribe(q)
            events = asyncio.ensure_future(watch())
            S.bus.changed("editor", pid)
            while True:
                m = await ws.receive_json()
                p = must("projects", pid)
                if m.get("t") == "state":
                    link.state = {k: m.get(k) for k in ("active", "dirty", "problems", "views")}
                    S.bus.changed("editor", pid)
                elif m.get("t") == "wrote":
                    name = Path(str((m.get("paths") or ["a file"])[0])).name
                    label = {"create": "Created", "delete": "Deleted", "rename": "Renamed to"}.get(m.get("what"), "Edited")
                    # while an AI works, its own recorder is watching the same files and saves this with the next step
                    if not S.ide.busy(pid):
                        await S.ide.history.arecord(p, "you", kind={"Edited": "edit", "Created": "create", "Deleted": "delete"}.get(label, "edit"), label=f"{label} {name}")
                elif m.get("t") == "review":
                    reply: Dict[str, Any] = {"id": m.get("id")}
                    try:
                        path = str(m["path"])
                        resolve_in_workspace(root, path)
                        if m.get("action") == "undo":
                            idle(pid)
                            await call(S.ide.history.discard, p, path)
                        else:
                            await call(S.ide.history.keep, p, path, m.get("base"))
                    except HTTPException as e:
                        reply["error"] = str(e.detail)
                    except (KeyError, PermissionDenied) as e:
                        reply["error"] = str(e)
                    await ws.send_json(reply)
        except (WebSocketDisconnect, asyncio.TimeoutError, ValueError, RuntimeError, HTTPException):
            pass
        finally:
            if events:
                events.cancel()
            if link:
                ed.links[link.project] = [x for x in ed.links.get(link.project, []) if x is not link]
                S.bus.changed("editor", link.project)

    # ------------------------------------------------------------ git
    @r.get("/{pid}/committed")
    async def committed(pid: str, path: str):
        """A file as it is in the last commit, for the diff view."""
        root = Path(project(pid)["path"])

        def get() -> Dict[str, Any]:
            f = resolve_in_workspace(root, path)
            top = gitops.repo_root(root).resolve()
            return {"content": gitops.git(root, "show", f"HEAD:{f.relative_to(top)}", check=False) if gitops.has_commits(root) else ""}
        return await call(get)

    @r.post("/{pid}/commit")
    async def commit(pid: str, body: Dict[str, Any] = Body(...)):
        p = project(pid)
        message, paths = str(body.get("message") or "").strip(), [str(x) for x in body.get("paths") or []]
        if not message or not paths:
            raise HTTPException(400, "Pick files and write a message first.")
        root = Path(p["path"])

        def go() -> str:
            top = gitops.repo_root(root).resolve()
            for x in paths:
                resolve_in_workspace(root, str(top / x))
            gitops.git(top, "add", "-A", "--", *[f":(literal){x}" for x in paths])
            gitops.git(top, "commit", "-m", message, "--", *[f":(literal){x}" for x in paths])
            return gitops.head(root)
        sha = await call(go)
        S.db.audit("user", "commit", {"project": pid, "commit": sha})
        S.bus.changed("move", pid)
        return {"commit": sha}

    # ------------------------------------------------------------ time machine
    @r.get("/{pid}/moves")
    async def moves(pid: str, limit: int = 200, before: Optional[int] = None):
        p = project(pid)
        if before is None and not S.ide.busy(pid):
            await call(S.ide.history.record, p, "you", label="Edits outside Atlas", kind="edit")
        return {"moves": S.ide.history.timeline(pid, limit, before),
                "reviews": [{"path": x["path"], "created": x["base"] is None} for x in S.ide.history.reviews(pid)], "busy": S.ide.busy(pid)}

    @r.get("/{pid}/moves/{mid}/file")
    async def move_file(pid: str, mid: int, path: str):
        """A file just before and just after one move."""
        project(pid)
        m = S.db.get("moves", mid)
        if not m or m["project_id"] != pid:
            raise HTTPException(404, "That moment is no longer in this project's history.")

        def get() -> Dict[str, Any]:
            out: Dict[str, Any] = {}
            for side in ("before", "after"):
                e = S.ide.history.entry(pid, m[f"{side}_tree"], path)
                data = S.ide.history.blob(pid, e[1]) if e else None
                out[side] = None if data is None else "" if b"\0" in data[:8000] else data.decode(errors="replace")[:fs.MAX_EDIT_BYTES]
                out["binary"] = out.get("binary") or bool(data and b"\0" in data[:8000])
            return out
        return await call(get)

    @r.post("/{pid}/undo")
    async def undo(pid: str, body: Dict[str, Any] = Body(...)):
        p = project(pid)
        idle(pid)
        scope = body.get("scope") or "move"
        if scope not in ("move", "from", "file") or not isinstance(body.get("move"), int):
            raise HTTPException(400, "Choose what to undo.")
        return await call(S.ide.history.undo, p, body["move"], scope, body.get("path"))

    @r.post("/{pid}/review")
    async def review(pid: str, body: Dict[str, Any] = Body(...)):
        p = project(pid)
        path = body.get("path")
        if body.get("action") == "undo":
            idle(pid)
            return await call(S.ide.history.discard, p, path)
        await call(S.ide.history.keep, p, path, body.get("base"))
        return {"ok": True}

    # ------------------------------------------------------------ running the app
    @r.get("/{pid}/run")
    async def run_state(pid: str):
        p = project(pid)
        cfg = await call(run_config, p)
        return {**S.ide.runs.view(pid), "config": {k: cfg[k] for k in ("command", "static", "test", "detected")}, "browser": bool(find_browser())}

    @r.put("/{pid}/run")
    async def run_set(pid: str, body: Dict[str, Any] = Body(...)):
        p = project(pid)
        cfg = {k: str(body.get(k) or "").strip()[:500] for k in ("command", "test")}
        for v in cfg.values():
            if v and classify_command(v, "auto", [], True)[0] == "deny":
                raise HTTPException(400, "Atlas won't run that command.")
        S.db.update("projects", pid, {"config": {**(p.get("config") or {}), "ide_run": cfg}})
        S.bus.changed("run", pid)
        return cfg

    @r.post("/{pid}/run")
    async def run_start(pid: str):
        p = project(pid)
        try:
            await S.ide.runs.start(pid, Path(p["path"]), run_config(p))
        except RunError as e:
            raise HTTPException(409, str(e))
        return S.ide.runs.view(pid)

    @r.post("/{pid}/run/stop")
    async def run_stop(pid: str):
        must("projects", pid)
        await S.ide.runs.stop(pid)
        return S.ide.runs.view(pid)

    # ------------------------------------------------------------ proofs
    @r.get("/{pid}/proofs")
    async def proofs(pid: str):
        must("projects", pid)
        rows = S.db.q("SELECT * FROM proofs WHERE project_id=? ORDER BY created_at DESC LIMIT 40", (pid,))
        return [{**x, "data": {k: v for k, v in x["data"].items() if k not in ("frames", "page", "log")}} for x in rows]

    @r.get("/proofs/{proof}/one")
    async def proof_one(proof: str):
        return must("proofs", proof)

    @r.post("/{pid}/prove")
    async def prove(pid: str, body: Dict[str, Any] = Body(default={})):
        """Prove now. Replays an earlier proof's steps, or plans new ones from what the user asked to check."""
        p = project(pid)
        if f"prove:{pid}" in S.ide.jobs:
            raise HTTPException(409, "A proof is already running.")
        steps, planner, title = None, None, str(body.get("ask") or "").strip()[:300]
        if body.get("replay"):
            old = must("proofs", str(body["replay"]))
            steps, title = old["data"].get("plan") or [], old["title"]
        elif title and body.get("provider_id") and body.get("model"):
            agent = {"provider_id": str(body["provider_id"]), "model": str(body["model"])}
            waiting = S.db.one("SELECT before_tree FROM moves WHERE project_id=? AND source='ai' AND before_tree!=after_tree ORDER BY id DESC LIMIT 1", (pid,))
            planner = S.ide.planner(agent, title, pid, waiting["before_tree"] if waiting else None)
        S.ide.spawn(f"prove:{pid}", S.ide.prover.prove(p, run_config(p), title=title or "The app opens", steps=steps, planner=planner))
        return {"ok": True}

    @r.get("/proofs/{proof}/{name}")
    async def proof_media(proof: str, name: str):
        must("proofs", proof)
        if not re.fullmatch(r"(\d{1,4}|last)\.jpg|proof\.mp4", name):
            raise HTTPException(404, "Not found")
        f = Prover.folder(proof) / name
        if not f.is_file():
            raise HTTPException(404, "Not found")
        return FileResponse(f, headers={"Cache-Control": "private, max-age=86400"})

    # ------------------------------------------------------------ races
    @r.get("/{pid}/races")
    async def races(pid: str):
        must("projects", pid)
        return S.db.q("SELECT * FROM races WHERE project_id=? ORDER BY created_at DESC LIMIT 30", (pid,))

    @r.post("/{pid}/races")
    async def race(pid: str, body: Dict[str, Any] = Body(...)):
        p = project(pid)
        prompt, picks = str(body.get("prompt") or "").strip(), body.get("models") or []
        if not prompt or len(picks) != 2:
            raise HTTPException(400, "Write what to build and pick two AIs.")
        if S.db.one("SELECT 1 FROM races WHERE project_id=? AND status='running'", (pid,)):
            raise HTTPException(409, "A race is already running here.")
        try:
            agents = [S.chat._assistant_agent({"provider_id": x.get("provider_id"), "model": x.get("model")}) for x in picks]
        except ChatError as e:
            raise HTTPException(400, str(e))
        try:
            return await S.ide.race(p, prompt, agents, body.get("prove") is not False)
        except (HistoryError, OSError) as e:
            raise HTTPException(409, str(e))

    @r.get("/{pid}/races/{rid}/file")
    async def race_file(pid: str, rid: str, side: str, path: str):
        race_row = must("races", rid)
        tree = (race_row["data"]["sides"].get(side) or {}).get("tree")
        if race_row["project_id"] != pid or not tree:
            raise HTTPException(404, "That version isn't ready.")

        def get() -> Dict[str, Any]:
            out = {}
            for k, t in (("before", race_row["base_tree"]), ("after", tree)):
                e = S.ide.history.entry(pid, t, path)
                data = S.ide.history.blob(pid, e[1]) if e else b""
                out[k] = "" if b"\0" in data[:8000] else data.decode(errors="replace")
            return out
        return await call(get)

    @r.post("/{pid}/races/{rid}/finish")
    async def race_finish(pid: str, rid: str, body: Dict[str, Any] = Body(default={})):
        project(pid)
        row = must("races", rid)
        if row["project_id"] != pid:
            raise HTTPException(404, "Race not found")
        if body.get("keep"):
            idle(pid)
        try:
            return await S.ide.finish_race(row, body.get("keep"))
        except (HistoryError, PermissionDenied, OSError) as e:
            raise HTTPException(409, str(e))

    # ------------------------------------------------------------ terminal
    @r.websocket("/{pid}/terminal")
    async def shell(socket: WebSocket, pid: str):
        host = (socket.headers.get("host") or "")
        origin = socket.headers.get("origin")
        ok = hmac.compare_digest(socket.query_params.get("token", ""), token) and host.split(":")[0] in ("127.0.0.1", "localhost", "testserver") \
            and (not origin or urlsplit(origin).netloc == host or urlsplit(origin).hostname in ("127.0.0.1", "localhost") and token_dev(origin))
        p = S.db.get("projects", pid) if ok else None
        if not p or not Path(p["path"]).is_dir():
            await socket.close(code=4401)
            return
        await socket.accept()

        async def checkpoint() -> None:
            try:
                await S.ide.history.arecord(p, "ai" if S.ide.busy(pid) else "you", kind="command", label="Ran a command")
            except (HistoryError, OSError):
                pass
        await terminal.serve(socket, Path(p["path"]), checkpoint)

    def token_dev(origin: str) -> bool:
        return urlsplit(origin).port == 5173  # `npm run dev` proxies here

    return r
