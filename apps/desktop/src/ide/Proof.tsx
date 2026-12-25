import React, { useEffect, useMemo, useRef, useState } from "react";
import { Pause, Play } from "lucide-react";
import { ago, useApi } from "../api";
import { cx, useAction } from "../components/ui";
import { ide, media, Pick, Proof, RunState, VERDICT } from "./model";
import { Empty } from "./parts";

const time = (s: number) => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const W = 1280, H = 800;

export function ProofSide({ pid, proofs, on, open, run, pick }: { pid: string; proofs: Proof[]; on?: string; open: (p: Proof) => void; run?: RunState; pick: Pick | null }) {
  const [ask, setAsk] = useState("");
  const { busy, run: act } = useAction();
  const going = proofs.some((p) => p.status === "running"), ready = !!(run && (run.config.command || run.config.static || run.config.test));
  return <><header className="lab">Proof</header>
    <form style={{ padding: "0 12px 12px", display: "grid", gap: 8 }} onSubmit={async (e) => { e.preventDefault(); if (await act("p", () => ide(pid, "/prove", { ask: ask.trim(), ...pick }))) setAsk(""); }}>
      <input aria-label="What should it try?" placeholder="What should it try?" value={ask} onChange={(e) => setAsk(e.target.value)} />
      <button className="btn w" disabled={going || !!busy || !ready}>{going ? "Trying it" : ask.trim() ? "Prove it" : "Check it opens"}</button>
      {run && !ready && <div className="mute">Tell Atlas how to start your app first, under Point.</div>}
      {run && !run.browser && ready && !!(run.config.command || run.config.static) && <div className="mute">Proof needs Chrome, Edge, Brave or Chromium on this Mac.</div>}
    </form>
    <div className="ide-scroll">{proofs.map((p) => <button key={p.id} onClick={() => open(p)} style={{ display: "block", width: "100%", textAlign: "left", padding: "10px 14px", ...(p.id === on ? { background: "#1b1b1e", boxShadow: "inset 2px 0 0 #fff" } : {}) }}>
      <div className="cut" style={{ fontWeight: 600, color: p.id === on ? "#fff" : "#a5a5ac" }}>{p.title}</div>
      <div className="row mute" style={{ justifyContent: "space-between", marginTop: 3, fontSize: 12.5 }}><span className={p.status === "running" ? "live" : ""} style={p.status === "broke" ? { color: "#fff", textDecoration: "underline", textUnderlineOffset: 3 } : undefined}>{VERDICT[p.status]}</span><span>{ago(p.created_at)}</span></div></button>)}
      {!proofs.length && <div className="mute" style={{ padding: "0 14px", lineHeight: 1.5 }}>When an AI changes something, Atlas opens your app, tries it, and records it here.</div>}
    </div></>;
}

export function ProofView({ pid, id, waiting, keep, seeCode, fix, side = true }: { pid: string; id: string; waiting: boolean; keep: () => void; seeCode?: () => void; fix: (text: string) => void; side?: boolean }) {
  const { data: p } = useApi<Proof>(`/ide/proofs/${id}/one`, ["proof"]);
  const { busy, run } = useAction();
  const [at, setAt] = useState(0), [playing, setPlaying] = useState(false);
  const frames = p?.data.frames || [], total = Math.max(p?.data.seconds || 0, 0.1), steps = p?.data.steps || [];
  const track = useRef<HTMLDivElement>(null), started = useRef("");
  useEffect(() => { frames.forEach((_, i) => { new Image().src = media(id, `${i}.jpg`); }); }, [id, frames.length]);
  useEffect(() => { if (frames.length && started.current !== id) { started.current = id; setAt(0); setPlaying(!matchMedia("(prefers-reduced-motion: reduce)").matches); } }, [id, frames.length]);
  useEffect(() => {
    if (!playing) return;
    let raf = 0, last = performance.now();
    const tick = (n: number) => { const d = (n - last) / 1000; last = n; setAt((v) => { if (v + d >= total) { setPlaying(false); return total; } return v + d; }); raf = requestAnimationFrame(tick); };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, total]);
  const frame = useMemo(() => { let i = 0; while (i + 1 < frames.length && frames[i + 1] <= at) i++; return i; }, [at, frames]);
  let step = -1; steps.forEach((s, i) => { if (s.t <= at + 0.01) step = i; });
  const cur = steps[step], fresh = cur && at - cur.t < 1.3;
  const seek = (x: number) => { const r = track.current!.getBoundingClientRect(); setPlaying(false); setAt(Math.min(total, Math.max(0, ((x - r.left) / r.width) * total))); };
  if (!p) return null;
  if (p.status === "running") return <Empty title={p.title}><span className="live">{steps.length ? steps[steps.length - 1].label : "Opening your app"}</span></Empty>;
  const replay = () => run("r", () => ide(pid, "/prove", { replay: id }));
  return <div className={cx("proof", !side && "narrow")}>
    <div style={{ minWidth: 0 }}>
      {frames.length > 0 ? <>
        <div className="film"><img src={media(id, `${frame}.jpg`)} alt={`Recording of the app, ${cur ? cur.label : "opening"}`} />
          {fresh && cur.rect && <div className="hit" style={{ left: `${(cur.rect[0] / W) * 100}%`, top: `${(cur.rect[1] / H) * 100}%`, width: `${(cur.rect[2] / W) * 100}%`, height: `${(cur.rect[3] / H) * 100}%` }} />}
          {fresh && step > 0 && <div className="cap"><span className="cut">{cur.label}</span></div>}</div>
        <div className="row" style={{ gap: 14, marginTop: 16 }}>
          <button className="send" style={{ width: 32, height: 32 }} aria-label={playing ? "Pause" : "Play"} onClick={() => { if (!playing && at >= total) setAt(0); setPlaying(!playing); }}>{playing ? <Pause size={15} strokeWidth={2.2} /> : <Play size={15} strokeWidth={2.2} />}</button>
          <div ref={track} className="scrub" role="slider" tabIndex={0} aria-label="Recording" aria-valuemin={0} aria-valuemax={Math.round(total)} aria-valuenow={Math.round(at)}
            onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); seek(e.clientX); }} onPointerMove={(e) => { if (e.buttons) seek(e.clientX); }}
            onKeyDown={(e) => { const d = { ArrowRight: 0.5, ArrowLeft: -0.5 }[e.key]; if (d) { setPlaying(false); setAt((v) => Math.min(total, Math.max(0, v + d))); } }}>
            <div className="fill2" style={{ width: `${(at / total) * 100}%` }} />{steps.map((s, i) => <i key={i} className={s.t <= at ? "past" : ""} style={{ left: `${(s.t / total) * 100}%` }} />)}</div>
          <span className="mono mute" style={{ fontSize: 12 }}>{time(at)} / {time(total)}</span></div></>
        : p.data.log ? <pre className="mono" style={{ margin: 0, border: "1px solid #29292d", padding: 16, fontSize: 12, lineHeight: "20px", whiteSpace: "pre-wrap", color: "#a5a5ac", overflowWrap: "anywhere" }}>{p.data.log}</pre>
          : <div className="film" style={{ display: "flex" }}><Empty title="No recording">{p.data.reason}</Empty></div>}
    </div>
    <div>
      <div className="verdict">{VERDICT[p.status]}</div>
      <div className="mute" style={{ fontSize: 14, marginTop: 4, overflowWrap: "anywhere" }}>{p.data.reason}</div>
      {!!steps.length && <div className="lab" style={{ marginTop: 28, paddingBottom: 9, borderBottom: "1px solid #29292d" }}>What it tried</div>}
      {steps.map((s, i) => <button key={i} className={cx("tried", i === step && frames.length > 0 && "on", !s.ok && "bad")} onClick={() => { setPlaying(false); setAt(Math.min(total, s.t + 0.05)); }}>
        {frames.length > 0 && <span className="mono dim" style={{ fontSize: 12 }}>{time(s.t)}</span>}<b className="grow" style={{ overflowWrap: "anywhere" }}>{s.label}</b><span className={s.ok ? "mute" : ""} style={{ textAlign: "right", ...(s.ok ? {} : { textDecoration: "underline", textUnderlineOffset: 3 }) }}>{s.result}</span></button>)}
      <div className="row" style={{ marginTop: 22, flexWrap: "wrap" }}>
        {p.status === "broke" ? <button className="btn w big" onClick={() => fix(`This broke when Atlas tried the app: ${p.data.reason} Fix it.`)}>Fix it</button>
          : waiting && p.status !== "error" ? <button className="btn w big" onClick={keep}>Keep change</button> : null}
        {seeCode && <button className="btn big" onClick={seeCode}>See code</button>}
        <button className="btn big" disabled={!!busy} onClick={replay}>Try again</button></div>
    </div>
  </div>;
}
