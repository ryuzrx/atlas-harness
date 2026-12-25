"""The user's own shell, on a real pseudo-terminal."""
from __future__ import annotations

import asyncio
import errno
import fcntl
import json
import os
import pty
import signal
import struct
import subprocess
import termios
from pathlib import Path
from typing import Any, Awaitable, Callable, Dict, Optional

from ..security import scrubbed_env


class Terminal:
    def __init__(self, cwd: Path, cols: int = 100, rows: int = 24):
        self.master, slave = pty.openpty()
        self.resize(cols, rows)
        shell = os.environ.get("SHELL") or ""
        if not Path(shell).is_file():
            shell = next((s for s in ("/bin/zsh", "/bin/bash", "/bin/sh") if Path(s).is_file()), "/bin/sh")

        def controlling_tty() -> None:
            fcntl.ioctl(0, termios.TIOCSCTTY, 0)

        try:
            # Atlas's own token and any inherited keys stay out; a login shell loads the user's profile.
            self.proc = subprocess.Popen([shell, "-l"], cwd=str(cwd), stdin=slave, stdout=slave, stderr=slave,
                                         env=scrubbed_env({"TERM": "xterm-256color", "COLORTERM": "truecolor", "TERM_PROGRAM": "Atlas"}),
                                         start_new_session=True, preexec_fn=controlling_tty, close_fds=True)
        except Exception:
            os.close(self.master)
            raise
        finally:
            os.close(slave)
        os.set_blocking(self.master, False)

    def resize(self, cols: int, rows: int) -> None:
        size = struct.pack("HHHH", max(2, min(rows, 500)), max(2, min(cols, 1000)), 0, 0)
        fcntl.ioctl(self.master, termios.TIOCSWINSZ, size)

    def at_prompt(self) -> bool:
        """True when the shell itself is in front, so Enter is about to start a command."""
        try:
            return os.tcgetpgrp(self.master) == os.getpgid(self.proc.pid)
        except OSError:
            return False

    async def write(self, data: bytes) -> None:
        while data:
            try:
                data = data[os.write(self.master, data):]
            except BlockingIOError:
                await asyncio.sleep(0.01)

    def close(self) -> None:
        for sig in (signal.SIGHUP, signal.SIGKILL):
            if self.proc.poll() is not None:
                break
            try:
                os.killpg(self.proc.pid, sig)
            except (ProcessLookupError, PermissionError):
                break
            try:
                self.proc.wait(0.5)
            except subprocess.TimeoutExpired:
                continue
        os.close(self.master)


async def serve(socket: Any, cwd: Path, checkpoint: Callable[[], Awaitable[Any]]) -> None:
    """Bridge one WebSocket to one shell. `checkpoint` runs before each command and when output settles."""
    loop = asyncio.get_running_loop()
    term = Terminal(cwd)
    out: asyncio.Queue = asyncio.Queue()
    settle: Optional[asyncio.TimerHandle] = None
    dirty = False

    def settled() -> None:
        nonlocal dirty
        if term.at_prompt():
            dirty = False
            asyncio.ensure_future(checkpoint())
        elif dirty:
            arm(2.0)

    def arm(delay: float) -> None:
        nonlocal settle
        if settle:
            settle.cancel()
        settle = loop.call_later(delay, settled)

    def readable() -> None:
        try:
            data = os.read(term.master, 65536)
        except BlockingIOError:
            return
        except OSError as e:
            if e.errno != errno.EIO:
                raise
            data = b""
        if not data:
            loop.remove_reader(term.master)
        out.put_nowait(data)
        if data and dirty:
            arm(0.6)
        if out.qsize() > 200:  # a runaway command: let the window catch up
            loop.remove_reader(term.master)
            loop.call_later(0.1, resume)

    def resume() -> None:
        if closed:
            return
        if out.qsize() > 50:
            loop.call_later(0.1, resume)
        else:
            loop.add_reader(term.master, readable)

    async def pump() -> None:
        while True:
            data = await out.get()
            if not data:
                await socket.send_text(json.dumps({"exit": term.proc.poll()}))
                return
            await socket.send_bytes(data)

    closed = False
    loop.add_reader(term.master, readable)
    sender = asyncio.ensure_future(pump())
    try:
        while True:
            msg: Dict[str, Any] = await socket.receive()
            if msg["type"] == "websocket.disconnect":
                break
            if msg.get("bytes") is not None:
                data = msg["bytes"]
                if b"\r" in data and term.at_prompt():
                    try:  # remember the files as they are, so even `rm` can be undone
                        await asyncio.wait_for(asyncio.shield(checkpoint()), 3)
                    except asyncio.TimeoutError:
                        pass
                    dirty = True
                    arm(0.6)
                await term.write(data)
            elif msg.get("text"):
                size = json.loads(msg["text"])
                if "cols" in size:
                    term.resize(int(size["cols"]), int(size["rows"]))
    finally:
        closed = True
        if settle:
            settle.cancel()
        sender.cancel()
        loop.remove_reader(term.master)
        await asyncio.to_thread(term.close)
        if dirty:
            await checkpoint()
