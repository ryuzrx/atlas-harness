import React, { useEffect, useRef, useState } from "react";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { TOKEN } from "../api";

export function Term({ pid, shown, fontSize }: { pid: string; shown: boolean; fontSize: number }) {
  const host = useRef<HTMLDivElement>(null);
  const live = useRef<{ term: Terminal; size: () => void } | null>(null);
  const [session, setSession] = useState(0);
  const [ended, setEnded] = useState(false);
  useEffect(() => {
    const g = ["#1b1b1e", "#d6d6da", "#d6d6da", "#d6d6da", "#a5a5ac", "#b4b4bc", "#b4b4bc", "#d6d6da"];
    const names = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"];
    const colors = Object.fromEntries(names.flatMap((n, i) => [[n, g[i]], ["bright" + n[0].toUpperCase() + n.slice(1), i ? "#ffffff" : "#66666d"]]));
    const term = new Terminal({ fontFamily: '"JetBrains Mono", ui-monospace, Menlo, monospace', fontSize, lineHeight: 1.35, cursorBlink: true, scrollback: 5000,
      theme: { background: "#000000", foreground: "#a5a5ac", cursor: "#ffffff", cursorAccent: "#000000", selectionBackground: "#3a3a42", ...colors } });
    const f = new FitAddon();
    term.loadAddon(f);
    term.open(host.current!);
    const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/ide/${pid}/terminal?token=${encodeURIComponent(TOKEN)}`);
    ws.binaryType = "arraybuffer";
    const size = () => { if (host.current?.clientHeight) { f.fit(); if (ws.readyState === 1) ws.send(JSON.stringify({ cols: term.cols, rows: term.rows })); } };
    live.current = { term, size };
    ws.onopen = size;
    ws.onmessage = (e) => { if (typeof e.data === "string") setEnded(true); else term.write(new Uint8Array(e.data)); };
    ws.onclose = () => setEnded(true);
    const enc = new TextEncoder();
    term.onData((d) => { if (ws.readyState === 1) ws.send(enc.encode(d)); });
    const ro = new ResizeObserver(size);
    ro.observe(host.current!);
    void document.fonts?.load('13px "JetBrains Mono"').then(() => { term.options.fontFamily = term.options.fontFamily + " "; size(); });
    if (session) term.focus();
    return () => { ro.disconnect(); ws.onclose = ws.onmessage = null; ws.close(); term.dispose(); };
  }, [pid, session]);
  useEffect(() => { const l = live.current; if (l && l.term.options.fontSize !== fontSize) { l.term.options.fontSize = fontSize; l.size(); } }, [fontSize]);
  return <div style={{ flex: 1, minHeight: 0, display: shown ? "flex" : "none", flexDirection: "column" }}>
    {ended && <div className="ide-note"><span className="grow">This terminal has ended.</span><button className="btn" onClick={() => { setEnded(false); setSession((n) => n + 1); }}>Start a new one</button></div>}
    <div ref={host} className="ide-term" aria-label="Terminal" />
  </div>;
}
