"""Editor files: read, save, create, move, delete, search, and find where an element was written."""
from __future__ import annotations

import ast
import hashlib
import json
import os
import re
import shutil
import tempfile
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional

from ..security import PermissionDenied, is_secret_file, resolve_in_workspace

MAX_EDIT_BYTES = 4_000_000
CODE = {".html", ".htm", ".js", ".jsx", ".ts", ".tsx", ".mjs", ".vue", ".svelte", ".astro", ".css", ".scss", ".less", ".py", ".rb", ".php",
        ".erb", ".ejs", ".hbs", ".jinja", ".j2", ".go", ".rs", ".swift", ".md", ".mdx", ".json"}


class FileError(Exception):
    pass


class Stale(FileError):
    pass


def version(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()[:16]


def read(root: Path, rel: str) -> Dict[str, Any]:
    f = resolve_in_workspace(root, rel)
    if not f.is_file():
        raise FileNotFoundError(f"{rel} is not there any more.")
    size = f.stat().st_size
    if size > MAX_EDIT_BYTES:
        return {"path": rel, "size": size, "unreadable": "This file is too big to open here."}
    data = f.read_bytes()
    try:
        if b"\0" in data[:8000]:
            raise ValueError
        text = data.decode("utf-8")
    except ValueError:
        return {"path": rel, "size": size, "unreadable": "This isn't a text file."}
    eol = "\r\n" if "\r\n" in text and text.count("\r\n") == text.count("\n") else "\n"
    return {"path": rel, "size": size, "content": text, "eol": eol, "version": version(data)}


def write(root: Path, rel: str, content: str, expected: Optional[str]) -> str:
    """Save atomically. `expected` is the version the editor opened; None means the file must be new."""
    f = resolve_in_workspace(root, rel)
    data = content.encode("utf-8")
    if len(data) > MAX_EDIT_BYTES:
        raise FileError("This file is too big to save here.")
    if f.is_dir():
        raise FileError("A folder already has that name.")
    if expected is None and f.exists():
        raise Stale(f"{f.name} already exists.")
    if expected is not None and (not f.is_file() or version(f.read_bytes()) != expected):
        raise Stale(f"{f.name} changed on disk since you opened it.")
    f.parent.mkdir(parents=True, exist_ok=True)
    mode = f.stat().st_mode & 0o777 if f.exists() else 0o644
    fd, tmp = tempfile.mkstemp(prefix=".atlas-", dir=str(f.parent))
    try:
        with os.fdopen(fd, "wb") as out:
            out.write(data)
        os.chmod(tmp, mode)
        os.replace(tmp, f)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)
    return version(data)


def _own(root: Path, rel: str) -> Path:
    """The entry itself (not what a link points at), which must sit inside the project."""
    root = root.resolve()
    p = resolve_in_workspace(root, str(Path(rel).parent)) / Path(rel).name
    if p == root or p.name in ("", ".", "..", ".git") or is_secret_file(p):
        raise PermissionDenied("That can't be changed from here.")
    if not os.path.lexists(p):
        raise FileNotFoundError(f"{rel} is not there any more.")
    return p


def rename(root: Path, rel: str, to: str) -> None:
    src = _own(root, rel)
    dest = resolve_in_workspace(root, to)
    if os.path.lexists(dest):
        raise FileError(f"{dest.name} already exists.")
    if src in dest.parents:
        raise FileError("A folder can't be moved into itself.")
    dest.parent.mkdir(parents=True, exist_ok=True)
    os.rename(src, dest)


def delete(root: Path, rel: str) -> None:
    p = _own(root, rel)
    if p.is_dir() and not p.is_symlink():
        shutil.rmtree(p)
    else:
        p.unlink()


def search(root: Path, names: Iterable[str], query: str, *, regex: bool = False, case: bool = False, limit: int = 400) -> List[Dict[str, Any]]:
    if not query or len(query) > 400:
        return []
    try:
        rx = re.compile(query if regex else re.escape(query), 0 if case else re.I)
    except re.error as e:
        raise FileError(f"That pattern isn't valid: {e}")
    root, out, n = root.resolve(), [], 0
    for rel in names:
        f = root / rel
        try:
            if f.is_symlink() or is_secret_file(f) or f.stat().st_size > MAX_EDIT_BYTES:
                continue
            data = f.read_bytes()
        except OSError:
            continue
        if b"\0" in data[:8000]:
            continue
        hits = []
        for i, line in enumerate(data.decode(errors="replace").splitlines(), 1):
            m = rx.search(line[:2000])
            if m:
                start = max(0, m.start() - 40)
                hits.append({"line": i, "col": m.start() + 1, "text": line[start:start + 200], "at": m.start() - start, "len": m.end() - m.start()})
                n += 1
                if n >= limit:
                    break
        if hits:
            out.append({"path": rel, "hits": hits})
        if n >= limit:
            break
    return out


def problems(root: Path, rel: str) -> List[Dict[str, Any]]:
    """Syntax errors in files Atlas can parse itself, without running anything from the project."""
    f = resolve_in_workspace(root, rel)
    if not f.is_file() or f.stat().st_size > MAX_EDIT_BYTES or f.suffix not in (".py", ".json"):
        return []
    text = f.read_text(errors="replace")
    try:
        if f.suffix == ".py":
            ast.parse(text)
        elif f.name not in ("tsconfig.json", "jsconfig.json") and ".vscode" not in f.parts:  # those allow comments
            json.loads(text)
    except SyntaxError as e:
        return [{"path": rel, "line": e.lineno or 1, "col": e.offset or 1, "message": (e.msg or "Syntax error").capitalize()}]
    except ValueError as e:
        return [{"path": rel, "line": getattr(e, "lineno", 1), "col": getattr(e, "colno", 1), "message": getattr(e, "msg", str(e))}]
    except RecursionError:
        return []
    return []


def locate(root: Path, names: Iterable[str], el: Dict[str, Any]) -> List[Dict[str, Any]]:
    """Best guesses for where an element on the page was written, most likely first."""
    root = root.resolve()
    known = set(names)
    hint = el.get("source") if isinstance(el.get("source"), dict) else {}
    hinted = None
    if hint.get("file"):
        raw = str(hint["file"]).split("?")[0]
        for cand in (raw, raw.lstrip("/"), raw.split("/@fs", 1)[-1]):
            p = Path(cand)
            rel = str(p.relative_to(root)) if p.is_absolute() and root in p.parents else cand
            if rel in known:
                hinted = rel
                break
    out: List[Dict[str, Any]] = []
    if hinted and isinstance(hint.get("line"), int):
        out.append({"path": hinted, "line": hint["line"], "why": el.get("name") or "", "score": 1000})
    tag, id_ = str(el.get("tag") or ""), str(el.get("id") or "")
    classes = [str(c) for c in el.get("classes") or [] if c][:12]
    text = " ".join(str(el.get("text") or "").split())[:60]
    needles: List[Any] = []
    if id_:
        needles += [(re.compile(r"""\bid\s*=\s*["'{`]*""" + re.escape(id_) + r"""(?![\w-])"""), 60, f"#{id_}"),
                    (re.compile("#" + re.escape(id_) + r"(?![\w-])"), 34, f"#{id_}"),
                    (re.compile(r"""["'`]""" + re.escape(id_) + r"""["'`]"""), 24, id_)]
    for c in classes:
        weight = 26 if len(c) > 3 else 6
        needles += [(re.compile(r"""class(Name)?\s*=[^>]*(?<![\w-])""" + re.escape(c) + r"(?![\w-])"), weight, c),
                    (re.compile(r"\." + re.escape(c) + r"(?![\w-])[^;]*\{"), weight + 4, f".{c}")]
    if len(text) >= 2:
        needles.append((re.compile(r"(?<!\w)" + re.escape(text) + r"(?!\w)"), 30, text))
    for rel in known:
        f = root / rel
        if f.suffix.lower() not in CODE or f.is_symlink() or is_secret_file(f) or f.name in ("package-lock.json",):
            continue
        try:
            if f.stat().st_size > 600_000:
                continue
            lines = f.read_text(errors="replace").splitlines()
        except OSError:
            continue
        style = f.suffix.lower() in (".css", ".scss", ".less")
        best: Dict[int, List[Any]] = {}
        for i, line in enumerate(lines, 1):
            if len(line) > 3000:
                continue
            for rx, w, why in needles:
                if rx.search(line):
                    b = best.setdefault(i, [0, why])
                    b[0] += w
        for i, (score, why) in best.items():
            if not style and tag and f"<{tag}" in lines[i - 1]:
                score += 14
            score += 40 if rel == hinted else 0
            score -= 25 if re.search(r"(^|/)(tests?|__tests__|dist|build|docs)/|\.(test|spec)\.|\.md$|\.json$", rel) else 0
            if score > 0:
                out.append({"path": rel, "line": i, "why": why, "score": score})
    out.sort(key=lambda r: (-r["score"], r["path"], r["line"]))
    seen: Dict[str, int] = {}
    picked = []
    for r in out:
        if seen.get(r["path"], 0) < 2:
            seen[r["path"]] = seen.get(r["path"], 0) + 1
            picked.append(r)
    if hinted and not any(r["path"] == hinted for r in picked):
        picked.insert(0, {"path": hinted, "line": 1, "why": el.get("name") or "", "score": 50})
    return picked[:5]
