"""Time machine: a private snapshot store beside each project.

Snapshots live in a bare Git repository inside Atlas's data folder, never in the project. The
project's own `.git` is not read or written, so this works for folders that don't use Git too.
Credential files, dependency folders, ignored files and very large files are never copied.
"""
from __future__ import annotations

import asyncio
import os
import shutil
import subprocess
import tempfile
import threading
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from ..config import data_dir
from ..db import DB, now
from ..events import EventBus
from ..security import SECRET_PATTERNS, PermissionDenied, is_secret_file, resolve_in_workspace

MAX_FILE_BYTES = 20 * 1024 * 1024
MAX_FILES_LISTED = 400
EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"
JUNK = ["node_modules", ".venv", "venv", "__pycache__", ".next", ".nuxt", ".svelte-kit", ".turbo", "target", ".tox",
        ".mypy_cache", ".pytest_cache", ".gradle", "DerivedData", ".build", ".DS_Store"]

Entry = Tuple[str, str]  # (mode, blob sha)


class HistoryError(Exception):
    pass


class History:
    def __init__(self, db: DB, bus: EventBus):
        self.db, self.bus = db, bus
        self._locks: Dict[str, threading.RLock] = {}
        self._guard = threading.Lock()

    # ------------------------------------------------------------ private repository
    def lock(self, pid: str) -> threading.RLock:
        with self._guard:
            return self._locks.setdefault(pid, threading.RLock())

    def _store(self, pid: str) -> Path:
        d = data_dir() / "history" / f"{pid}.git"
        if not (d / "HEAD").is_file():
            d.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            self._raw(["init", "-q", "--bare", str(d)])
            d.chmod(0o700)
            (d / "info").mkdir(exist_ok=True)
            # Raw bytes in, raw bytes out: no line-ending conversion or filters from .gitattributes.
            (d / "info" / "attributes").write_text("* -text -filter -ident -working-tree-encoding\n")
            keep = ["!.env.example", "!.env.sample", "!.env.template"]
            (d / "info" / "exclude").write_text("\n".join(JUNK + SECRET_PATTERNS + keep) + "\n")
        return d

    @staticmethod
    def _raw(args: List[str], *, cwd: Optional[Path] = None, env: Optional[Dict[str, str]] = None,
             data: Optional[bytes] = None, ok: Tuple[int, ...] = (0,)) -> bytes:
        base = {"PATH": os.environ.get("PATH", "/usr/bin:/bin") + ":/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin",
                "HOME": str(Path.home()), "LANG": "en_US.UTF-8", "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1",
                "GIT_TERMINAL_PROMPT": "0", "GIT_LITERAL_PATHSPECS": "1", "GIT_OPTIONAL_LOCKS": "0",
                "GIT_AUTHOR_NAME": "Atlas", "GIT_AUTHOR_EMAIL": "atlas@localhost",
                "GIT_COMMITTER_NAME": "Atlas", "GIT_COMMITTER_EMAIL": "atlas@localhost"}
        r = subprocess.run(["git", *args], cwd=str(cwd) if cwd else None, env={**base, **(env or {})}, input=data,
                           capture_output=True, timeout=120)
        if r.returncode not in ok:
            raise HistoryError(r.stderr.decode(errors="replace").strip()[:500] or f"git {args[0]} failed")
        return r.stdout

    def _git(self, pid: str, *args: str, root: Optional[Path] = None, index: Optional[Path] = None,
             data: Optional[bytes] = None, ok: Tuple[int, ...] = (0,)) -> bytes:
        store = self._store(pid)
        env = {"GIT_DIR": str(store), "GIT_INDEX_FILE": str(index or store / "atlas-index")}
        if root:
            env["GIT_WORK_TREE"] = str(root)
        return self._raw(["-c", "gc.auto=0", "-c", "core.quotePath=false", "-c", "core.fsmonitor=false",
                          "-c", "core.bare=false", *args], cwd=root or store, env=env, data=data, ok=ok)

    # ------------------------------------------------------------ snapshots
    def tree_of(self, pid: str, root: Path, index: Optional[Path] = None) -> str:
        """Store the folder's current contents and return its tree id."""
        root = root.resolve()
        listed = self._git(pid, "ls-files", "-z", "-o", "-m", "--exclude-standard", root=root, index=index)
        paths = []
        for raw in dict.fromkeys(p for p in listed.split(b"\0") if p):
            if raw.endswith(b"/"):
                continue  # a nested repository
            f = root / os.fsdecode(raw)
            try:
                if not f.is_symlink() and (is_secret_file(f) or f.stat().st_size > MAX_FILE_BYTES or not f.is_file()):
                    continue
            except FileNotFoundError:
                pass  # deleted: --remove below records it
            except OSError:
                continue
            paths.append(raw)
        if paths:
            self._git(pid, "update-index", "-z", "--add", "--remove", "--replace", "--stdin", root=root, index=index,
                      data=b"\0".join(paths) + b"\0")
        return self._git(pid, "write-tree", root=root, index=index).decode().strip()

    def _last(self, pid: str) -> Optional[str]:
        out = self._git(pid, "rev-parse", "-q", "--verify", "refs/heads/timeline^{tree}", ok=(0, 1)).decode().strip()
        return out or None

    def pin(self, pid: str, tree: str, ref: str = "refs/heads/timeline") -> None:
        """Commit a tree so Git never treats it as garbage."""
        parent = self._git(pid, "rev-parse", "-q", "--verify", ref, ok=(0, 1)).decode().strip()
        commit = self._git(pid, "commit-tree", tree, *(["-p", parent] if parent else []), "-m", "snapshot").decode().strip()
        self._git(pid, "update-ref", ref, commit)

    def diff(self, pid: str, a: str, b: str) -> List[Dict[str, Any]]:
        if a == b:
            return []
        parts = self._git(pid, "diff-tree", "-r", "-z", "--no-renames", a, b).split(b"\0")
        out = []
        for meta, path in zip(parts[0::2], parts[1::2]):
            old_mode, new_mode, old, new, status = meta.decode().lstrip(":").split(" ")
            out.append({"path": os.fsdecode(path), "status": status[0],
                        "before": None if status[0] == "A" else (old_mode, old),
                        "after": None if status[0] == "D" else (new_mode, new)})
        return out

    def counts(self, pid: str, a: str, b: str) -> Dict[str, Tuple[int, int]]:
        out = {}
        for row in self._git(pid, "diff-tree", "-r", "-z", "--numstat", "--no-renames", a, b).split(b"\0"):
            bits = row.split(b"\t", 2)
            if len(bits) == 3:
                out[os.fsdecode(bits[2])] = tuple(int(x) if x.isdigit() else 0 for x in bits[:2])
        return out  # type: ignore[return-value]

    def patch(self, pid: str, a: str, b: str) -> str:
        return self._git(pid, "diff-tree", "-r", "-p", "--no-renames", "--no-ext-diff", a, b).decode(errors="replace")

    def entry(self, pid: str, tree: str, path: str) -> Optional[Entry]:
        out = self._git(pid, "ls-tree", "-z", tree, "--", path).split(b"\0")[0]
        if not out:
            return None
        mode, kind, sha = out.split(b"\t", 1)[0].decode().split(" ")
        return (mode, sha) if kind == "blob" else None

    def blob(self, pid: str, sha: str) -> bytes:
        return self._git(pid, "cat-file", "blob", sha)

    def files(self, pid: str, root: Path) -> List[str]:
        with self.lock(pid):   # two requests writing the same index would fail
            self.tree_of(pid, root)
            return [os.fsdecode(p) for p in self._git(pid, "ls-files", "-z").split(b"\0") if p]

    # ------------------------------------------------------------ recording
    def record(self, project: Dict[str, Any], source: str, *, actor: str = "", kind: str = "", label: str = "",
               task_id: Optional[str] = None, data: Optional[Dict[str, Any]] = None, always: bool = False) -> Optional[Dict[str, Any]]:
        """Snapshot now. Adds a move when files changed since the last one (or `always`)."""
        pid, root = project["id"], Path(project["path"])
        with self.lock(pid):
            before = self._last(pid)
            after = self.tree_of(pid, root)
            if before is None:
                self.pin(pid, after)
                before = after
            if before == after and not always:
                return None
            changes = self.diff(pid, before, after)
            if changes:
                self.pin(pid, after)
                lines = self.counts(pid, before, after)
                what, auto = self._describe(changes)
                kind, label = kind or what, label or auto
                # say what really happened to the files, not which tool the AI reached for
                if source == "ai" and (kind in ("edit", "read", "search", "tool") or (kind == "command" and what == "delete")):
                    kind, label = what, auto
            else:
                lines = {}
            files = [{"path": c["path"], "status": c["status"], "added": lines.get(c["path"], (0, 0))[0],
                      "removed": lines.get(c["path"], (0, 0))[1]} for c in changes[:MAX_FILES_LISTED]]
            move = self.db.insert("moves", {
                "project_id": pid, "task_id": task_id, "source": source, "actor": actor, "kind": kind or "edit",
                "label": label[:160], "before_tree": before, "after_tree": after, "files": files,
                "data": {**(data or {}), **({"total_files": len(changes)} if len(changes) > MAX_FILES_LISTED else {})},
                "at": now()})
            if source == "ai":
                for c in changes[:MAX_FILES_LISTED]:
                    mode, sha = c["before"] or (None, None)
                    self.db.x("INSERT OR IGNORE INTO reviews(project_id,path,base,mode,at) VALUES(?,?,?,?,?)",
                              (pid, c["path"], sha, mode, now()))
            if changes:
                self._tidy(pid, after)
        self.bus.changed("move", pid)
        return move

    async def arecord(self, *a: Any, **k: Any) -> Optional[Dict[str, Any]]:
        return await asyncio.to_thread(lambda: self.record(*a, **k))

    @staticmethod
    def _describe(changes: List[Dict[str, Any]]) -> Tuple[str, str]:
        kinds = {c["status"] for c in changes}
        kind = {"A": "create", "D": "delete"}.get(next(iter(kinds)), "edit") if len(kinds) == 1 else "edit"
        verb = {"create": "Created", "delete": "Deleted", "edit": "Edited"}[kind]
        what = Path(changes[0]["path"]).name if len(changes) == 1 else f"{len(changes)} files"
        return kind, f"{verb} {what}"

    # ------------------------------------------------------------ changes waiting for Keep / Undo
    def _tidy(self, pid: str, tree: str) -> None:
        for r in self.db.q("SELECT * FROM reviews WHERE project_id=?", (pid,)):
            cur = self.entry(pid, tree, r["path"])
            if (cur[1] if cur else None) == r["base"]:
                self.db.x("DELETE FROM reviews WHERE project_id=? AND path=?", (pid, r["path"]))

    def reviews(self, pid: str) -> List[Dict[str, Any]]:
        return self.db.q("SELECT path, base, at FROM reviews WHERE project_id=? ORDER BY path", (pid,))

    def review_base(self, pid: str, path: str) -> Optional[Dict[str, Any]]:
        r = self.db.one("SELECT * FROM reviews WHERE project_id=? AND path=?", (pid, path))
        if not r:
            return None
        return {"text": self.blob(pid, r["base"]).decode(errors="replace") if r["base"] else "", "created": r["base"] is None}

    def keep(self, project: Dict[str, Any], path: Optional[str] = None, text: Optional[str] = None) -> None:
        """Accept a file (or all of them). With `text`, only part was accepted and `text` is the new base."""
        pid = project["id"]
        with self.lock(pid):
            if path is None:
                self.db.x("DELETE FROM reviews WHERE project_id=?", (pid,))
            elif text is None:
                self.db.x("DELETE FROM reviews WHERE project_id=? AND path=?", (pid, path))
            else:
                sha = self._git(pid, "hash-object", "-w", "--stdin", data=text.encode()).decode().strip()
                self.db.x("UPDATE reviews SET base=?, mode=COALESCE(mode,'100644') WHERE project_id=? AND path=?", (sha, pid, path))
        self.bus.changed("move", pid)

    def discard(self, project: Dict[str, Any], path: Optional[str] = None) -> Dict[str, Any]:
        """Put a file (or every unreviewed file) back to how it was before the AI touched it."""
        pid, root = project["id"], Path(project["path"])
        with self.lock(pid):
            self.record(project, "you", label="Edits outside Atlas", kind="edit")
            rows = self.db.q("SELECT * FROM reviews WHERE project_id=?" + (" AND path=?" if path else ""), (pid, path) if path else (pid,))
            if not rows:
                raise HistoryError("There is nothing to undo here.")
            for r in rows:
                self._put(pid, root, r["path"], (r["mode"] or "100644", r["base"]) if r["base"] else None)
            name = Path(rows[0]["path"]).name if len(rows) == 1 else f"{len(rows)} files"
            move = self.record(project, "you", kind="undo", label=f"Undid {name}")
            for r in rows:
                self.db.x("DELETE FROM reviews WHERE project_id=? AND path=?", (pid, r["path"]))
        self.bus.changed("move", pid)
        return {"move": move, "files": [r["path"] for r in rows], "conflicts": []}

    # ------------------------------------------------------------ going back
    def undo(self, project: Dict[str, Any], move_id: int, scope: str = "move", path: Optional[str] = None) -> Dict[str, Any]:
        """scope: `from` puts everything back to just before this move; `move` undoes only this move, keeping
        later work; `file` does that for one file. The undo is itself a move, so it can be undone."""
        pid = project["id"]
        with self.lock(pid):
            move = self.db.get("moves", move_id)
            if not move or move["project_id"] != pid:
                raise HistoryError("That moment is no longer in this project's history.")
            self.record(project, "you", label="Edits outside Atlas", kind="edit")
            current = self._last(pid) or EMPTY_TREE
            if scope == "from":
                done, conflicts = self.apply(project, current, move["before_tree"])
                undone = [r["id"] for r in self.db.q("SELECT id FROM moves WHERE project_id=? AND id>=? AND undone=0 AND before_tree!=after_tree",
                                                     (pid, move_id))]
                label = f"Went back to before “{move['label']}”"
            else:
                if scope == "file" and not path:
                    raise HistoryError("Choose a file.")
                done, conflicts = self.apply(project, move["after_tree"], move["before_tree"], only=path if scope == "file" else None)
                whole = scope == "move" or {f["path"] for f in move["files"]} == {path}
                undone = [move_id] if whole and not conflicts else []
                label = f"Undid “{move['label']}”" if scope == "move" else f"Put back {Path(path or '').name}"
            if not done:
                return {"move": None, "files": [], "conflicts": conflicts}
            made = self.record(project, "you", kind="undo", label=label, data={"undoes": undone})
            for i in undone:
                self.db.update("moves", i, {"undone": 1})
            for i in (move["data"] or {}).get("undoes") or [] if move["kind"] == "undo" and undone else []:
                self.db.update("moves", i, {"undone": 0})
        self.bus.changed("move", pid)
        return {"move": made, "files": done, "conflicts": conflicts}

    def apply(self, project: Dict[str, Any], base: str, target: str, only: Optional[str] = None) -> Tuple[List[str], List[str]]:
        """Bring the change base -> target into the project, merging with anything done since."""
        pid, root = project["id"], Path(project["path"])
        current = self.tree_of(pid, root)
        done, conflicts = [], []
        for c in self.diff(pid, base, target):
            path = c["path"]
            if only is not None and path != only:
                continue
            cur, old, new = self.entry(pid, current, path), c["before"], c["after"]
            if cur == new:
                continue
            if cur == old:
                self._put(pid, root, path, new)
            else:
                merged = self._merge(pid, cur, old, new)
                if merged is None:
                    conflicts.append(path)
                    continue
                self._put(pid, root, path, cur, merged)
            done.append(path)
        return done, conflicts

    def _merge(self, pid: str, cur: Optional[Entry], old: Optional[Entry], new: Optional[Entry]) -> Optional[bytes]:
        if not cur or not old or not new or "120000" in (cur[0], old[0], new[0]):
            return None
        with tempfile.TemporaryDirectory(prefix="atlas-merge-") as d:
            names = []
            for name, e in (("cur", cur), ("old", old), ("new", new)):
                data = self.blob(pid, e[1])
                if b"\0" in data[:8000]:
                    return None
                p = Path(d) / name
                p.write_bytes(data)
                names.append(str(p))
            r = subprocess.run(["git", "merge-file", "-p", *names], capture_output=True, cwd=d)
            return r.stdout if r.returncode == 0 else None

    def _put(self, pid: str, root: Path, rel: str, entry: Optional[Entry], data: Optional[bytes] = None) -> None:
        """Write one stored file back. The parent is resolved so a symlinked folder can't lead outside."""
        root = root.resolve()
        parent = resolve_in_workspace(root, str(Path(rel).parent))
        dest = parent / Path(rel).name
        if dest.name == ".git" or is_secret_file(dest):
            raise PermissionDenied(f"'{dest.name}' can't be restored.")
        if entry is None:
            if dest.is_symlink() or dest.is_file():
                dest.unlink()
            while parent != root and parent.is_dir() and not any(parent.iterdir()):
                parent.rmdir()
                parent = parent.parent
            return
        content = data if data is not None else self.blob(pid, entry[1])
        if parent.exists() and not parent.is_dir():
            raise HistoryError(f"{rel} can't be put back: something else now has its folder's name.")
        parent.mkdir(parents=True, exist_ok=True)
        if dest.is_dir() and not dest.is_symlink():
            raise HistoryError(f"{rel} can't be put back: a folder now has that name.")
        fd, tmp = tempfile.mkstemp(prefix=".atlas-", dir=str(parent))
        os.close(fd)
        try:
            if entry[0] == "120000":
                os.unlink(tmp)
                os.symlink(os.fsdecode(content), tmp)
            else:
                Path(tmp).write_bytes(content)
                os.chmod(tmp, 0o755 if entry[0] == "100755" else 0o644)
            os.replace(tmp, dest)
        finally:
            if os.path.lexists(tmp):
                os.unlink(tmp)

    # ------------------------------------------------------------ copies for races
    def export(self, pid: str, tree: str, dest: Path) -> None:
        dest.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix="atlas-index-") as d:
            index = Path(d) / "index"
            self._git(pid, "read-tree", tree, index=index)
            self._git(pid, "checkout-index", "-a", "-q", f"--prefix={dest}/", root=dest, index=index)

    def forget(self, pid: str) -> None:
        shutil.rmtree(data_dir() / "history" / f"{pid}.git", ignore_errors=True)

    def timeline(self, pid: str, limit: int = 200, before: Optional[int] = None) -> List[Dict[str, Any]]:
        sql = "SELECT * FROM moves WHERE project_id=?"
        args: List[Any] = [pid]
        if before:
            sql += " AND id<?"
            args.append(before)
        return self.db.q(sql + " ORDER BY id DESC LIMIT ?", (*args, max(1, min(limit, 1000))))[::-1]


# ---------------------------------------------------------------- turning agent events into moves

READS = {"read", "read_file", "list_dir", "ls", "glob", "notebookread", "list_attachments"}
SEARCHES = {"grep", "search", "web_search", "websearch", "webfetch"}
SHELLS = {"bash", "shell", "run_command", "git", "terminal"}
WRITES = {"edit", "write", "multiedit", "notebookedit", "write_file", "edit_file", "apply_patch", "patch"}
SKIP = {"finish", "todowrite", "remember", "send_message", "ask_user", "taskcreate", "taskupdate"}


def describe_step(tool: str, args: Dict[str, Any]) -> Optional[Tuple[str, str]]:
    """(kind, label) for the timeline, in plain words."""
    name = (tool or "").lower()
    target = Path(str(args.get("file_path") or args.get("path") or args.get("notebook_path") or "")).name
    if name in SKIP or not name:
        return None
    if name in READS:
        return "read", f"Read {target}" if target else "Looked around"
    if name in SEARCHES:
        return "search", "Searched"
    if name in SHELLS:
        cmd = " ".join(str(args.get("command") or args.get("action") or "").split())
        if any(w in cmd for w in ("pytest", "npm test", "cargo test", "go test", "swift test", "vitest", "jest", "npm run test")):
            return "test", "Ran tests"
        if any(w in cmd for w in (" build", "tsc", "make", "xcodebuild")):
            return "build", "Built"
        return "command", f"Ran {cmd.split(' ')[0].rsplit('/', 1)[-1][:24] or 'a command'}"
    if name in WRITES:
        return "edit", f"Edited {target}" if target else "Edited files"
    return "tool", tool[:40]


class StepRecorder:
    """Wraps a run's event callback so each finished step lands on the project's timeline."""

    def __init__(self, history: History, project: Dict[str, Any], task_id: str, actor: str, emit):
        self.history, self.project, self.task_id, self.actor, self.emit = history, project, task_id, actor, emit
        self.calls: Dict[str, Tuple[str, Dict[str, Any]]] = {}

    async def __call__(self, type_: str, data: Dict[str, Any]) -> None:
        await self.emit(type_, data)
        if type_ == "tool_call":
            args = data.get("args")
            self.calls[str(data.get("id"))] = (str(data.get("tool") or ""), args if isinstance(args, dict) else {})
            return
        if type_ == "tool_result":
            tool, args = self.calls.pop(str(data.get("id")), (str(data.get("tool") or ""), {}))
            step = describe_step(tool, args)
            if not step:
                return
            extra = {"failed": True} if data.get("is_error") or data.get("ok") is False else {}
            if step[0] in ("command", "test", "build"):
                extra["command"] = str(args.get("command") or "")[:400]
            await self._add(step[0], step[1], extra)
        elif type_ == "file_edit":
            await self._add("edit", "", {}, always=False)

    async def _add(self, kind: str, label: str, data: Dict[str, Any], always: bool = True) -> None:
        try:
            await self.history.arecord(self.project, "ai", actor=self.actor, kind=kind, label=label, task_id=self.task_id,
                                       data=data, always=always)
        except (HistoryError, OSError, subprocess.SubprocessError) as e:
            await self.emit("error", {"message": f"Time machine could not record this step: {e}"})
