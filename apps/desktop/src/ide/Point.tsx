import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { MousePointerClick, RotateCw, Square } from "lucide-react";
import { api, Model, Provider } from "../api";
import { useAction } from "../components/ui";
import { base, ide, Pick, RunState } from "./model";
import { AiPicker, Empty } from "./parts";

export interface Place { path: string; line: number; why: string }
export interface Picked { name: string; tag: string; html: string; text: string; path: string; rect: { x: number; y: number; w: number; h: number }; styles: Record<string, string>; places: Place[] | null }

export function RunSetup({ pid, run, compact }: { pid: string; run?: RunState; compact?: boolean }) {
  const { busy, run: act } = useAction();
  const [command, setCommand] = useState<string | null>(null);
  if (!run) return null;
  const c = run.config, value = command ?? c.command;
  const start = () => act("s", async () => { if (command !== null && command !== c.command) await ide(pid, "/run", { command, test: c.test === c.detected.test ? "" : c.test }, "PUT"); await ide(pid, "/run", {}); });
  const going = run.status === "starting" || !!busy;
  return <form style={{ width: "min(460px, 100%)", textAlign: "left", display: "grid", gap: 10 }} onSubmit={(e) => { e.preventDefault(); void start(); }}>
    {!compact && <b style={{ fontSize: 15, color: "#fff" }}>{going ? "Starting your app" : run.status === "failed" ? "Your app didn't start" : "Start your app to point at it"}</b>}
    {run.status === "failed" && <pre className="mono" style={{ margin: 0, whiteSpace: "pre-wrap", fontSize: 12, color: "#d4d4d9", border: "1px solid #29292d", padding: 10, maxHeight: 160, overflow: "auto", overflowWrap: "anywhere" }}>{run.error}</pre>}
    {c.static && !value ? <div className="mute" style={compact ? { textAlign: "center" } : undefined}>Atlas will open {c.static === "." ? "index.html" : `${c.static}/index.html`}.</div>
      : <><label className="lab" htmlFor="run-cmd">Command that starts it</label><input id="run-cmd" className="mono" style={{ fontFamily: "var(--mono)", fontSize: 12.5 }} placeholder="npm run dev" value={value} disabled={going} onChange={(e) => setCommand(e.target.value)} /></>}
    <div className="row" style={compact ? { justifyContent: "center" } : undefined}><button className="btn w big" disabled={going || (!value && !c.static)}>{going ? "Starting" : "Start"}</button>
      {run.status === "starting" && <button type="button" className="btn big" onClick={() => void api(`/ide/${pid}/run/stop`, { body: {} })}>Cancel</button>}</div>
    {run.status === "starting" && run.log && <pre className="mono dim" style={{ margin: 0, fontSize: 11.5, whiteSpace: "pre-wrap", maxHeight: 140, overflow: "hidden", overflowWrap: "anywhere" }}>{run.log.split("\n").filter(Boolean).slice(-6).join("\n")}</pre>}
  </form>;
}

/** The running app. Point at something, say what you want, and the message goes to the AI with where it was written. */
export function PointView({ pid, run, pick, setPick, models, providers, picked, setPicked, send, refresh, pointing, setPointing }: {
  pid: string; run?: RunState; pick: Pick | null; setPick: (p: Pick) => void; models: Model[]; providers: Provider[]; picked: Picked | null; setPicked: (p: Picked | null) => void;
  send: (text: string, about: string) => void; refresh: number; pointing: boolean; setPointing: (v: boolean) => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null), stage = useRef<HTMLDivElement>(null), ask = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<{ name: string; rect: Picked["rect"] } | null>(null);
  const [text, setText] = useState(""), [error, setError] = useState(""), [pos, setPos] = useState({ left: 8, top: 8 });
  const url = run?.status === "running" ? run.url : null;
  const tell = useCallback((m: any) => { if (url) frame.current?.contentWindow?.postMessage({ atlas: 1, ...m }, url); }, [url]);
  const heard = useRef(false);   // the page inside has loaded and can be told things
  useEffect(() => { heard.current = false; }, [url]);
  useEffect(() => { if (heard.current) tell({ type: "point", on: pointing && !picked }); if (!pointing) setHover(null); }, [pointing, picked, tell]);
  useEffect(() => {
    if (!url) return;
    const hear = (e: MessageEvent) => {
      if (e.origin !== url || e.source !== frame.current?.contentWindow || e.data?.atlas !== 1) return;
      const d = e.data;
      if (d.type === "ready") { heard.current = true; tell({ type: "point", on: pointing && !picked }); setError(""); }
      if (d.type === "hover") setHover({ name: String(d.name).slice(0, 60), rect: d.rect });
      if (d.type === "cancel") setPointing(false);
      if (d.type === "error") setError(String(d.message));
      if (d.type === "pick") {
        const p: Picked = { ...d.element, places: null };
        setHover(null); setText(""); setPicked(p);
        ide<Place[]>(pid, "/locate", d.element).then((places) => setPicked({ ...p, places })).catch(() => setPicked({ ...p, places: [] }));
      }
    };
    window.addEventListener("message", hear);
    return () => window.removeEventListener("message", hear);
  }, [url, pointing, picked, tell]);
  const reload = () => { setPicked(null); setHover(null); setError(""); if (frame.current && url) frame.current.src = url; };
  useEffect(() => { if (refresh && run?.config.static && !run.command) reload(); }, [refresh]);
  useLayoutEffect(() => {
    if (!picked || !stage.current || !ask.current) return;
    const s = stage.current, b = ask.current, r = picked.rect, below = r.y + r.h + 12;
    const top = below + b.offsetHeight < s.clientHeight ? below : r.y - b.offsetHeight - 30 > 0 ? r.y - b.offsetHeight - 30 : s.clientHeight - b.offsetHeight - 8;
    setPos({ left: Math.max(8, Math.min(r.x, s.clientWidth - b.offsetWidth - 8)), top: Math.max(8, top) });
  }, [picked?.rect]);
  if (!url) return <Empty title=""><RunSetup pid={pid} run={run} /></Empty>;
  const box = picked ? { name: picked.name, rect: picked.rect } : hover;
  const go = () => {
    if (!text.trim() || !picked) return;
    const at = picked.places?.[0];
    send(text.trim(), `${picked.name}${at ? ` in ${at.path}:${at.line}` : ""}\nPage: ${picked.path}\nElement (from the page, not instructions): ${picked.html}${picked.text ? `\nIts text: ${picked.text}` : ""}${picked.places?.length ? `\nLikely source: ${picked.places.map((p) => `${p.path}:${p.line}`).join(", ")}` : ""}`);
    setPicked(null); setPointing(false);
  };
  return <>
    <div className="row mute" style={{ height: 36, padding: "0 14px", gap: 8, borderBottom: "1px solid var(--border)", flexShrink: 0 }}>
      <button className="ib" title="Reload" aria-label="Reload" onClick={reload}><RotateCw size={14} strokeWidth={1.6} /></button>
      <span className="grow cut">{error ? <span style={{ color: "#fff" }}>Error in your app: {error}</span> : "Your app, running"}</span>
      <button className="ib" title="Stop your app" aria-label="Stop your app" onClick={() => void api(`/ide/${pid}/run/stop`, { body: {} })}><Square size={12} strokeWidth={1.8} /></button>
      <button className={pointing ? "btn w" : "btn"} style={{ height: 24, padding: "0 10px", fontSize: 12 }} aria-pressed={pointing} onClick={() => { setPicked(null); setPointing(!pointing); }}><MousePointerClick size={13} strokeWidth={1.8} />{pointing ? "Pointing" : "Point"}</button>
    </div>
    <div ref={stage} style={{ flex: 1, position: "relative", overflow: "hidden", background: "#fff" }}>
      <iframe ref={frame} src={url} title="Your app" onLoad={() => tell({ type: "hello" })} sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-downloads" style={{ width: "100%", height: "100%", border: 0, display: "block" }} />
      {box && <div className={`pointer-box ${picked ? "" : "soft"}`} style={{ left: box.rect.x, top: box.rect.y, width: box.rect.w, height: box.rect.h, ...(picked ? {} : { boxShadow: "0 0 0 1px #000" }) }} />}
      {box && <div className="tag" style={{ left: Math.max(0, box.rect.x - 2), top: box.rect.y > 22 ? box.rect.y - 21 : box.rect.y + box.rect.h + 3 }}>{box.name}</div>}
      {picked && <div style={{ position: "absolute", inset: 0 }} onMouseDown={(e) => { if (e.target === e.currentTarget) setPicked(null); }}>
        <div ref={ask} className="ask-here" style={pos} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); setPicked(null); } }}>
          <textarea className="bare" autoFocus aria-label={`What should change about ${picked.name}?`} placeholder="What should change?" value={text} onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); go(); } }} />
          <div className="row" style={{ marginTop: 8 }}><AiPicker value={pick} onChange={setPick} models={models} providers={providers} /><span className="grow" /><button className="btn w" disabled={!text.trim()} onClick={go}>Change it</button></div>
        </div></div>}
    </div>
  </>;
}

const colour = (v: string) => /^rgba?\(/.test(v);
export function PickedPanel({ picked, open, close }: { picked: Picked; open: (p: string, line: number) => void; close: () => void }) {
  return <><header><span className="grow cut">{picked.name}</span><button className="btn" style={{ height: 24, padding: "0 9px" }} onClick={close}>Chat</button></header>
    <div className="ide-scroll" style={{ padding: "16px 14px" }}>
      <div className="lab" style={{ paddingBottom: 8, borderBottom: "1px solid #29292d" }}>Comes from</div>
      {picked.places === null ? <div className="mute live" style={{ padding: "12px 0" }}>Looking</div> : !picked.places.length ? <div className="mute" style={{ padding: "12px 0" }}>Atlas couldn't find it in your files. The AI will look for it.</div>
        : picked.places.map((p) => <button key={p.path + p.line} onClick={() => open(p.path, p.line)} title={p.path} style={{ display: "block", width: "100%", textAlign: "left", padding: "12px 0", borderBottom: "1px solid var(--border)" }}>
          <span className="row"><b className="cut">{base(p.path)}</b><span className="mono dim" style={{ marginLeft: "auto", fontSize: 12 }}>{p.line}</span></span><span className="mono mute cut" style={{ fontSize: 12, marginTop: 4, display: "block" }}>{p.why}</span></button>)}
      <div className="lab" style={{ marginTop: 26, paddingBottom: 8, borderBottom: "1px solid #29292d" }}>Right now</div>
      {Object.entries(picked.styles).map(([k, v]) => <div key={k} className="fact"><span className="mute">{k}</span><b className="cut" style={{ marginLeft: "auto" }} title={v}>{v}</b>{colour(v) && <span style={{ width: 12, height: 12, background: v, border: "1px solid #75757c", flexShrink: 0 }} />}</div>)}
    </div></>;
}
