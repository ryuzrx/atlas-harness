"""Proof: open the app in a real browser, use it, record it, and say plainly whether it worked.

The verdict never comes from a model. A model may suggest what to try, but every step is carried out
with real clicks and keys, and "works" needs every step to succeed, at least one thing to have been
checked on screen, and no uncaught error in the page.
"""
from __future__ import annotations

import asyncio
import base64
import contextlib
import fcntl
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any, Awaitable, Callable, Dict, List, Optional

from ..config import data_dir
from ..db import DB, new_id, now
from ..events import EventBus
from ..security import classify_command, sandbox_wrap, scrubbed_env, shell_argv
from .runner import ANSI, RunError, RunManager

WIDTH, HEIGHT = 1280, 800
MAX_STEPS, MAX_FRAMES, MAX_SECONDS = 14, 900, 90
KEEP_PROOFS = 40
ACTIONS = ("open", "click", "type", "press", "expect", "expect_gone", "wait", "scroll")

BROWSERS = ["Google Chrome.app/Contents/MacOS/Google Chrome", "Chromium.app/Contents/MacOS/Chromium",
            "Microsoft Edge.app/Contents/MacOS/Microsoft Edge", "Brave Browser.app/Contents/MacOS/Brave Browser"]

KEYS = {"enter": ("Enter", "Enter", 13, "\r"), "return": ("Enter", "Enter", 13, "\r"), "escape": ("Escape", "Escape", 27, ""),
        "esc": ("Escape", "Escape", 27, ""), "tab": ("Tab", "Tab", 9, ""), "space": (" ", "Space", 32, " "),
        "backspace": ("Backspace", "Backspace", 8, ""), "delete": ("Delete", "Delete", 46, ""),
        "arrowup": ("ArrowUp", "ArrowUp", 38, ""), "arrowdown": ("ArrowDown", "ArrowDown", 40, ""),
        "arrowleft": ("ArrowLeft", "ArrowLeft", 37, ""), "arrowright": ("ArrowRight", "ArrowRight", 39, "")}

# Finds what a person would mean by a name: visible text, label, placeholder, or a CSS selector.
PAGE_JS = r"""
(() => {
  const norm = (s) => (s || "").replace(/\s+/g, " ").trim().toLowerCase();
  const shown = (e) => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none" && +s.opacity > 0.02; };
  const ACT = "a,button,input,textarea,select,summary,label,[role=button],[role=tab],[role=menuitem],[role=checkbox],[role=switch],[onclick],[contenteditable=true],[tabindex]";
  const name = (e) => e.getAttribute("aria-label") || (e.labels && e.labels[0]?.innerText) || (e.tagName === "INPUT" && /button|submit/.test(e.type) ? e.value : "") || e.innerText || e.placeholder || e.title || e.name || e.id || "";
  const find = (q, field) => {
    if (/^[.#\[]/.test(q) || /^[a-z]+[.#\[>]/.test(q)) { try { const e = [...document.querySelectorAll(q)].find(shown); if (e) return e; } catch {} }
    const want = norm(q);
    let pool = [...document.querySelectorAll(field ? "input,textarea,select,[contenteditable=true]" : ACT)].filter(shown);
    const names = (e) => [name(e), e.placeholder, e.title, e.name, e.id, e.getAttribute("aria-label")].map(norm).filter(Boolean);
    let hit = pool.find((e) => names(e).includes(want)) || pool.filter((e) => names(e).some((n) => n.includes(want))).sort((a, b) => name(a).length - name(b).length)[0];
    if (!hit && !field) hit = [...document.body.querySelectorAll("*")].filter((e) => shown(e) && norm(e.innerText).includes(want)).pop();
    if (!hit && field && pool.length === 1) hit = pool[0];
    return hit;
  };
  window.__atlasProof = {
    at(q, field) {
      const e = find(q, field); if (!e) return null;
      e.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      const r = e.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height, name: name(e).trim().slice(0, 60), disabled: !!e.disabled };
    },
    clear(q) { const e = find(q, true); if (!e) return; e.focus(); if (e.select) e.select(); else document.getSelection().selectAllChildren(e); },
    has(q) {
      if (/^[#\[]/.test(q)) { try { return [...document.querySelectorAll(q)].some(shown); } catch { } }
      const w = norm(q);
      return norm(document.body.innerText).includes(w) || norm(document.title).includes(w) || [...document.querySelectorAll("input,textarea,select")].some((e) => shown(e) && norm(e.value).includes(w));
    },
    outline() {
      const seen = new Set(), items = [];
      for (const e of document.querySelectorAll(ACT)) { if (!shown(e)) continue; const n = name(e).trim().replace(/\s+/g, " ").slice(0, 60); const k = e.tagName + n; if (seen.has(k)) continue; seen.add(k); items.push({ tag: e.tagName.toLowerCase(), type: e.type || "", name: n }); if (items.length >= 60) break; }
      const media = document.querySelectorAll("canvas,svg,img,video").length;
      return { title: document.title, path: location.pathname + location.hash, text: (document.body?.innerText || "").trim().slice(0, 2500), items, media };
    },
  };
})()
"""


class ProofError(Exception):
    """The proof could not be carried out (which is not the same as the app being broken)."""


def find_browser() -> Optional[str]:
    override = os.environ.get("ATLAS_BROWSER")
    if override:
        return override if Path(override).is_file() else None
    if sys.platform == "darwin":
        for base in (Path("/Applications"), Path.home() / "Applications"):
            for b in BROWSERS:
                if (base / b).is_file():
                    return str(base / b)
    return next((p for p in map(shutil.which, ("google-chrome", "chromium", "chromium-browser", "microsoft-edge")) if p), None)


class Browser:
    """A throwaway headless browser driven over a private pipe, with no debugging port open."""

    def __init__(self) -> None:
        self.proc: Optional[subprocess.Popen] = None
        self.pending: Dict[int, asyncio.Future] = {}
        self.handlers: Dict[str, Callable[[Dict[str, Any]], None]] = {}
        self.session: Optional[str] = None
        self.n = 0
        self.buf = bytearray()

    async def start(self, network: bool) -> None:
        binary = find_browser()
        if not binary:
            raise ProofError("Proof needs Google Chrome, Edge, Brave or Chromium installed.")
        self.home = tempfile.mkdtemp(prefix="atlas-proof-")
        to_r, self.to_w = os.pipe()
        self.from_r, from_w = os.pipe()
        # keep clear of the two numbers the browser expects
        a, b = fcntl.fcntl(to_r, fcntl.F_DUPFD, 10), fcntl.fcntl(from_w, fcntl.F_DUPFD, 10)
        os.close(to_r)
        os.close(from_w)

        def wire() -> None:
            os.dup2(a, 3)
            os.dup2(b, 4)

        args = [binary, "--headless=new", "--remote-debugging-pipe", f"--user-data-dir={self.home}", "--no-first-run",
                "--no-default-browser-check", "--disable-extensions", "--disable-sync", "--disable-background-networking",
                "--disable-component-update", "--password-store=basic", "--use-mock-keychain", "--mute-audio", "--hide-scrollbars",
                f"--window-size={WIDTH},{HEIGHT}"]
        if not network:
            args.append("--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost")
        if sys.platform != "darwin" and os.geteuid() == 0:
            args += ["--no-sandbox", "--disable-dev-shm-usage"]  # Linux containers only
        try:
            self.proc = subprocess.Popen([*args, "about:blank"], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                         preexec_fn=wire, pass_fds=(3, 4), env=scrubbed_env(), start_new_session=True)
        except OSError as e:
            raise ProofError(f"The browser could not start: {e}")
        finally:
            os.close(a)
            os.close(b)
        os.set_blocking(self.from_r, False)
        os.set_blocking(self.to_w, False)
        asyncio.get_running_loop().add_reader(self.from_r, self._readable)
        target = await self.send("Target.createTarget", {"url": "about:blank"}, timeout=30)
        self.session = (await self.send("Target.attachToTarget", {"targetId": target["targetId"], "flatten": True}))["sessionId"]

    def _readable(self) -> None:
        try:
            data = os.read(self.from_r, 1 << 20)
        except BlockingIOError:
            return
        if not data:
            asyncio.get_running_loop().remove_reader(self.from_r)
            for f in self.pending.values():
                if not f.done():
                    f.set_exception(ProofError("The browser closed unexpectedly."))
            return
        self.buf.extend(data)
        while True:
            i = self.buf.find(b"\0")
            if i < 0:
                return
            msg = json.loads(bytes(self.buf[:i]))
            del self.buf[:i + 1]
            if "id" in msg:
                fut = self.pending.pop(msg["id"], None)
                if fut and not fut.done():
                    if "error" in msg:
                        fut.set_exception(ProofError(msg["error"].get("message", "Browser error")))
                    else:
                        fut.set_result(msg.get("result") or {})
            elif msg.get("method") in self.handlers:
                self.handlers[msg["method"]](msg.get("params") or {})

    async def _post(self, method: str, params: Optional[Dict[str, Any]]) -> int:
        self.n += 1
        n = self.n
        msg: Dict[str, Any] = {"id": n, "method": method, "params": params or {}}
        if self.session:
            msg["sessionId"] = self.session
        data = json.dumps(msg).encode() + b"\0"
        self.pending[n] = asyncio.get_running_loop().create_future()
        while data:
            try:
                data = data[os.write(self.to_w, data):]
            except BlockingIOError:
                await asyncio.sleep(0.005)
            except OSError:
                raise ProofError("The browser closed unexpectedly.")
        return n

    async def send(self, method: str, params: Optional[Dict[str, Any]] = None, timeout: float = 15) -> Dict[str, Any]:
        n = await self._post(method, params)
        try:
            return await asyncio.wait_for(self.pending[n], timeout)
        except asyncio.TimeoutError:
            raise ProofError("The page stopped responding.")
        finally:
            self.pending.pop(n, None)

    async def js(self, expr: str) -> Any:
        r = await self.send("Runtime.evaluate", {"expression": expr, "returnByValue": True, "awaitPromise": True})
        if r.get("exceptionDetails"):
            raise ProofError("The page could not be read.")
        return (r.get("result") or {}).get("value")

    def close(self) -> None:
        if not self.proc:
            return
        with contextlib.suppress(Exception):
            asyncio.get_running_loop().remove_reader(self.from_r)
        with contextlib.suppress(ProcessLookupError, PermissionError):
            os.killpg(self.proc.pid, 9)
        self.proc.wait()
        os.close(self.from_r)
        os.close(self.to_w)
        shutil.rmtree(self.home, ignore_errors=True)
        self.proc = None


def clean_steps(raw: Any) -> List[Dict[str, Any]]:
    """Accept only the actions Atlas can perform; ignore anything else a model wrote."""
    out: List[Dict[str, Any]] = []
    for s in raw if isinstance(raw, list) else []:
        if not isinstance(s, dict) or s.get("do") not in ACTIONS:
            continue
        step = {"do": s["do"], **{k: str(s[k])[:300] for k in ("target", "text", "key", "path") if s.get(k) not in (None, "")}}
        need = {"click": "target", "type": "text", "press": "key", "expect": "text", "expect_gone": "text"}.get(step["do"])
        if need and need not in step:
            continue
        if step["do"] == "open" and not step.get("path", "/").startswith("/"):
            continue
        out.append(step)
    return out[:MAX_STEPS]


def step_label(s: Dict[str, Any]) -> str:
    return {"open": f"Open {s.get('path', '/')}", "click": f"Click {s.get('target', '')}",
            "type": f"Type “{s.get('text', '')}”", "press": f"Press {s.get('key', '')}", "expect": f"Look for “{s.get('text', '')}”",
            "expect_gone": f"Check “{s.get('text', '')}” is gone", "wait": "Wait", "scroll": "Scroll down"}[s["do"]][:90]


Planner = Callable[[Dict[str, Any]], Awaitable[Dict[str, Any]]]


class Prover:
    def __init__(self, db: DB, bus: EventBus, runs: RunManager):
        self.db, self.bus, self.runs = db, bus, runs
        self.gate = asyncio.Semaphore(2)

    @staticmethod
    def folder(proof_id: str) -> Path:
        return data_dir() / "proofs" / proof_id

    async def prove(self, project: Dict[str, Any], cfg: Dict[str, Any], *, key: Optional[str] = None, root: Optional[Path] = None,
                    title: str = "", task_id: Optional[str] = None, planner: Optional[Planner] = None,
                    steps: Optional[List[Dict[str, Any]]] = None) -> Dict[str, Any]:
        """Run one proof to the end. Always returns a finished row: works, opens, broke, or error."""
        root = root or Path(project["path"])
        row = self.db.insert("proofs", {"id": new_id("proof"), "project_id": project["id"], "task_id": task_id,
                                        "title": title or "Checking your app", "status": "running", "data": {"steps": []}, "created_at": now()})
        self.bus.changed("proof", row["id"])
        data: Dict[str, Any] = {"kind": "web", "steps": [], "errors": [], "frames": [], "seconds": 0.0}
        status, reason = "error", ""
        try:
            async with self.gate:
                if cfg.get("command") or cfg.get("static"):
                    status, reason = await asyncio.wait_for(self._web(row, data, key or project["id"], root, cfg, planner, steps), 420)
                elif cfg.get("test"):
                    data["kind"] = "tests"
                    status, reason = await self._tests(data, root, cfg["test"])
                else:
                    reason = "Atlas couldn't tell how to run this project. Set a run command first."
        except asyncio.CancelledError:
            self._finish(row, data, "error", "Stopped.", title)
            raise
        except (ProofError, RunError) as e:
            reason = str(e)
            # an app that won't start is broken, not unproven
            if isinstance(e, RunError) and self.runs.view(key or project["id"])["status"] == "failed":
                status = "broke"
        except asyncio.TimeoutError:
            reason = "The proof took too long."
        except (OSError, ValueError, KeyError) as e:
            reason = f"The proof could not finish: {e}"
        return self._finish(row, data, status, reason, title)

    def _finish(self, row: Dict[str, Any], data: Dict[str, Any], status: str, reason: str, title: str) -> Dict[str, Any]:
        out = self.db.update("proofs", row["id"], {"status": status, "title": (data.pop("title", "") or title or row["title"])[:120],
                                                   "data": {**data, "reason": reason, "finished_at": now()}})
        old = self.db.q("SELECT id FROM proofs WHERE project_id=? ORDER BY created_at DESC LIMIT -1 OFFSET ?", (row["project_id"], KEEP_PROOFS))
        for r in old:
            shutil.rmtree(self.folder(r["id"]), ignore_errors=True)
            self.db.delete("proofs", r["id"])
        self.bus.changed("proof", row["id"])
        return out or row

    # ------------------------------------------------------------ command-line projects
    async def _tests(self, data: Dict[str, Any], root: Path, command: str) -> Any:
        s = self.db.settings()
        if classify_command(command, "auto", [], True)[0] == "deny":
            raise ProofError("That test command is blocked.")
        argv = shell_argv(command)
        if s.get("execution.sandbox_commands", True):
            argv = sandbox_wrap(argv, root, bool(s.get("execution.allow_network_in_commands", True)))
        t0 = time.monotonic()
        proc = await asyncio.create_subprocess_exec(*argv, cwd=str(root), env=scrubbed_env({"CI": "1", "NO_COLOR": "1"}), stdin=asyncio.subprocess.DEVNULL,
                                                    stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT, start_new_session=True)
        try:
            out, _ = await asyncio.wait_for(proc.communicate(), 600)
        except (asyncio.TimeoutError, asyncio.CancelledError) as e:
            with contextlib.suppress(ProcessLookupError):
                os.killpg(proc.pid, 9)
            await proc.wait()
            if isinstance(e, asyncio.CancelledError):
                raise
            raise ProofError("The tests took longer than 10 minutes.")
        ok = proc.returncode == 0
        data.update(command=command, log=ANSI.sub("", out.decode(errors="replace"))[-20000:], seconds=round(time.monotonic() - t0, 1),
                    steps=[{"label": f"Run {command}", "result": "Passed" if ok else f"Failed (exit {proc.returncode})", "ok": ok, "t": 0}])
        return ("works", "Your tests passed.") if ok else ("broke", "Your tests failed.")

    # ------------------------------------------------------------ web apps
    async def _web(self, row, data, key, root, cfg, planner: Optional[Planner], steps) -> Any:
        was_running = self.runs.view(key)["status"] == "running"
        run = await self.runs.start(key, root, cfg)
        assert run.preview
        url = run.preview.url
        folder = self.folder(row["id"])
        folder.mkdir(parents=True, exist_ok=True, mode=0o700)
        browser = Browser()
        network = bool(self.db.setting("execution.allow_network_in_commands"))
        errors: List[str] = data["errors"]
        frames: List[float] = data["frames"]
        clock = {"t0": 0.0, "last": -1.0}
        acks: set = set()

        def frame(p: Dict[str, Any]) -> None:
            t = asyncio.ensure_future(browser.send("Page.screencastFrameAck", {"sessionId": p["sessionId"]}))
            acks.add(t)
            t.add_done_callback(lambda f: (acks.discard(f), f.cancelled() or f.exception()))
            at = time.monotonic() - clock["t0"]
            if not clock["t0"] or len(frames) >= MAX_FRAMES or at - clock["last"] < 0.066:
                return
            clock["last"] = at
            (folder / f"{len(frames)}.jpg").write_bytes(base64.b64decode(p["data"]))
            frames.append(round(at, 3))

        def threw(p: Dict[str, Any]) -> None:
            d = p.get("exceptionDetails") or {}
            text = ((d.get("exception") or {}).get("description") or d.get("text") or "Error").splitlines()[0][:300]
            if text not in errors and len(errors) < 20:
                errors.append(text)

        try:
            await browser.start(network)
            browser.handlers.update({"Page.screencastFrame": frame, "Runtime.exceptionThrown": threw,
                                     "Page.javascriptDialogOpening": lambda p: asyncio.ensure_future(
                                         browser.send("Page.handleJavaScriptDialog", {"accept": True}))})
            for domain in ("Page", "Runtime"):
                await browser.send(f"{domain}.enable")
            await browser.send("Emulation.setDeviceMetricsOverride", {"width": WIDTH, "height": HEIGHT, "deviceScaleFactor": 1, "mobile": False})
            await browser.send("Page.addScriptToEvaluateOnNewDocument", {"source": "addEventListener('DOMContentLoaded',()=>{" + PAGE_JS + "})"})
            await self._open(browser, url + "/")
            outline = await self._outline(browser)
            if steps is None and planner:
                plan = await planner(outline)
                steps, data["title"] = clean_steps(plan.get("steps")), str(plan.get("title") or "")
                await self._open(browser, url + "/")  # the page may have moved on while the plan was written
            steps = clean_steps(steps)
            data["plan"] = steps
            errors.clear()
            clock["t0"] = time.monotonic()
            await browser.send("Page.startScreencast", {"format": "jpeg", "quality": 72, "maxWidth": WIDTH, "maxHeight": HEIGHT})
            await self._open(browser, url + "/")
            ok, checked = True, False
            page = await self._outline(browser)
            blank = not page["text"] and not page["media"]
            data["steps"].append({"label": "Open the app", "result": "Blank page" if blank else "Opened", "ok": not blank, "t": 0.0})
            self._progress(row, data)
            ok = not blank
            for s in steps if ok else []:
                if time.monotonic() - clock["t0"] > MAX_SECONDS:
                    raise ProofError("The proof took too long.")
                done = await self._step(browser, url, s, clock["t0"])
                data["steps"].append(done)
                checked = checked or s["do"] in ("expect", "expect_gone")
                self._progress(row, data)
                if not done["ok"]:
                    ok = False
                    break
                if errors:
                    done.update(ok=False, result="The app hit an error")
                    ok = False
                    break
                await asyncio.sleep(0.7)  # let the result be seen in the recording
            await asyncio.sleep(0.6)
            data["seconds"] = round(time.monotonic() - clock["t0"], 1)
            data["page"] = (await self._outline(browser))["text"][:1500]
            shot = await browser.send("Page.captureScreenshot", {"format": "jpeg", "quality": 80})
            (folder / "last.jpg").write_bytes(base64.b64decode(shot["data"]))
            with contextlib.suppress(ProofError):
                await browser.send("Page.stopScreencast")
        finally:
            browser.close()
            if not was_running and key != row["project_id"]:
                await self.runs.stop(key)
        await asyncio.to_thread(self._movie, folder, frames, data["seconds"])
        data["movie"] = (folder / "proof.mp4").is_file()
        bad = next((s for s in data["steps"] if not s["ok"]), None)
        if errors:
            return "broke", f"The app hit an error: {errors[0]}"
        if bad:
            return "broke", f"{bad['label']}: {bad['result'].lower()}."
        if not checked:  # never call it working when nothing on screen was looked at
            return "opens", "It opens without errors." + (" Nothing more specific was checked." if not steps else
                                                          " The steps went through, but nothing on screen was checked.")
        return "works", "Every step went through."

    def _progress(self, row: Dict[str, Any], data: Dict[str, Any]) -> None:
        self.db.update("proofs", row["id"], {"data": {k: v for k, v in data.items() if k != "frames"}})
        self.bus.changed("proof", row["id"])

    async def _open(self, b: Browser, url: str) -> None:
        r = await b.send("Page.navigate", {"url": url}, timeout=40)
        if r.get("errorText"):
            raise ProofError(f"The page did not open ({r['errorText']}).")
        await self._settle(b)

    async def _settle(self, b: Browser) -> None:
        """Wait for the page to finish loading and stop changing."""
        last, same = None, 0
        for _ in range(60):
            await asyncio.sleep(0.12)
            try:
                state = await b.js("document.readyState + '|' + (document.body ? document.body.innerHTML.length : 0)")
            except ProofError:
                continue  # mid-navigation
            same = same + 1 if state == last else 0
            last = state
            if str(state).startswith("complete") and same >= 3:
                break

    async def _outline(self, b: Browser) -> Dict[str, Any]:
        await b.js(PAGE_JS)
        return await b.js("__atlasProof.outline()") or {"title": "", "path": "/", "text": "", "items": [], "media": 0}

    async def _step(self, b: Browser, url: str, s: Dict[str, Any], t0: float) -> Dict[str, Any]:
        out: Dict[str, Any] = {"label": step_label(s), "do": s["do"], "ok": True, "result": "Done", "t": round(time.monotonic() - t0, 2)}
        q = lambda v: json.dumps(v)  # noqa: E731
        await b.js("window.__atlasProof||" + PAGE_JS)
        do = s["do"]
        if do == "open":
            await self._open(b, url + s.get("path", "/"))
            out["result"] = "Opened"
        elif do in ("click", "type"):
            field = do == "type"
            spot = None
            if s.get("target") or not field:
                for _ in range(20):
                    spot = await b.js(f"__atlasProof.at({q(s.get('target', ''))},{q(field)})")
                    if spot:
                        break
                    await asyncio.sleep(0.15)
                if not spot:
                    return {**out, "ok": False, "result": "Not on the page"}
                if spot["disabled"]:
                    return {**out, "ok": False, "result": "Can't be used right now"}
                x, y = spot["x"] + spot["w"] / 2, spot["y"] + spot["h"] / 2
                out["rect"] = [round(spot[k]) for k in ("x", "y", "w", "h")]
                await b.send("Input.dispatchMouseEvent", {"type": "mouseMoved", "x": x, "y": y})
                await asyncio.sleep(0.25)
                for kind in ("mousePressed", "mouseReleased"):
                    await b.send("Input.dispatchMouseEvent", {"type": kind, "x": x, "y": y, "button": "left", "clickCount": 1})
            if field:
                if s.get("target"):
                    await b.js(f"__atlasProof.clear({q(s['target'])})")
                for ch in s["text"][:200]:
                    await b.send("Input.insertText", {"text": ch})
                    await asyncio.sleep(0.03)
                out["result"] = "Typed"
            else:
                out["result"] = "Clicked"
            await self._settle(b)
        elif do == "press":
            name = s["key"].strip()
            k = KEYS.get(name.lower().replace(" ", "") or "space")
            if not k:
                if len(name) != 1:
                    return {**out, "ok": False, "result": "Unknown key"}
                k = (name, f"Key{name.upper()}" if name.isalpha() else "", ord(name.upper()), name)
            ev = {"key": k[0], "code": k[1], "windowsVirtualKeyCode": k[2]}
            await b.send("Input.dispatchKeyEvent", {"type": "keyDown", **ev, **({"text": k[3]} if k[3] else {})})
            await asyncio.sleep(0.05)
            await b.send("Input.dispatchKeyEvent", {"type": "keyUp", **ev})
            out["result"] = "Pressed"
            await self._settle(b)
        elif do in ("expect", "expect_gone"):
            want = do == "expect"
            for _ in range(28):
                try:
                    if bool(await b.js(f"window.__atlasProof && __atlasProof.has({q(s['text'])})")) == want:
                        out["result"] = "It's there" if want else "Gone"
                        break
                except ProofError:
                    pass
                await asyncio.sleep(0.15)
            else:
                return {**out, "ok": False, "result": "Never appeared" if want else "Still there"}
        elif do == "scroll":
            await b.send("Input.dispatchMouseEvent", {"type": "mouseWheel", "x": WIDTH / 2, "y": HEIGHT / 2, "deltaX": 0, "deltaY": 600})
            await asyncio.sleep(0.4)
        else:
            await asyncio.sleep(1.2)
        return out

    @staticmethod
    def _movie(folder: Path, frames: List[float], seconds: float) -> None:
        """A shareable file when ffmpeg is around. The IDE itself plays the frames directly."""
        ffmpeg = shutil.which("ffmpeg", path=scrubbed_env()["PATH"])
        if not ffmpeg or not frames:
            return
        ends = frames[1:] + [max(seconds, frames[-1] + 0.5)]
        listing = "".join(f"file '{i}.jpg'\nduration {max(0.04, e - s):.3f}\n" for i, (s, e) in enumerate(zip(frames, ends)))
        (folder / "frames.txt").write_text(listing + f"file '{len(frames) - 1}.jpg'\n")
        with contextlib.suppress(subprocess.SubprocessError, OSError):
            subprocess.run([ffmpeg, "-y", "-loglevel", "error", "-f", "concat", "-i", "frames.txt", "-vf", "pad=ceil(iw/2)*2:ceil(ih/2)*2,fps=30",
                            "-c:v", "libx264", "-preset", "veryfast", "-crf", "22", "-pix_fmt", "yuv420p", "-movflags", "+faststart", "proof.mp4"],
                           cwd=folder, capture_output=True, timeout=120, env=scrubbed_env())
        (folder / "frames.txt").unlink()
