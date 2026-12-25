import React, { useEffect, useRef } from "react";
import { File } from "lucide-react";
import { useApi } from "../api";
import { cx, useAction, useToast } from "../components/ui";
import { base, clock, ide, Move, Timeline } from "./model";
import { Compare } from "./Code";
import { Empty, MoveIcon } from "./parts";

export function useUndo(pid: string) {
  const { busy, run } = useAction();
  const toast = useToast();
  const undo = async (move: Move, scope: "from" | "move" | "file", path?: string) => {
    const r = await run("undo", () => ide<{ files: string[]; conflicts: string[] }>(pid, "/undo", { move: move.id, scope, path }));
    if (!r) return;
    if (r.conflicts.length) toast(`${r.conflicts.map(base).join(", ")} changed again since then, so ${r.conflicts.length === 1 ? "it was" : "they were"} left alone.`, "bad");
    else toast(r.files.length ? `Put back ${r.files.length === 1 ? base(r.files[0]) : `${r.files.length} files`}.` : "It's already back to how it was.", "ok");
  };
  return { undo, busy: !!busy };
}

export function Ruler({ moves, on, pick }: { moves: Move[]; on: number | null; pick: (m: Move) => void }) {
  const box = useRef<HTMLDivElement>(null), stick = useRef(true);
  useEffect(() => { if (on === null && stick.current && box.current) box.current.scrollLeft = box.current.scrollWidth; }, [moves, on]);
  useEffect(() => { if (on !== null) box.current?.querySelector(".on")?.scrollIntoView({ inline: "nearest", block: "nearest" }); }, [on]);
  if (!moves.length) return <Empty title="Nothing yet">Every change shows up here, and you can undo any of them.</Empty>;
  const step = (d: number) => { const i = on === null ? moves.length - 1 : moves.findIndex((m) => m.id === on); const m = moves[Math.min(moves.length - 1, Math.max(0, i + d))]; if (m) pick(m); };
  return <div className="ruler" ref={box} role="listbox" aria-label="Time machine" aria-orientation="horizontal"
    onScroll={(e) => { const t = e.currentTarget; stick.current = t.scrollWidth - t.scrollLeft - t.clientWidth < 40; }}
    onWheel={(e) => { if (!e.deltaX && box.current) box.current.scrollLeft += e.deltaY; }}
    onKeyDown={(e) => { if (e.key === "ArrowRight" || e.key === "ArrowLeft") { e.preventDefault(); step(e.key === "ArrowRight" ? 1 : -1); requestAnimationFrame(() => box.current?.querySelector<HTMLElement>(".on")?.focus()); } }}>
    {moves.map((m, i) => { const sel = m.id === on || (on === null && i === moves.length - 1); return <button key={m.id} role="option" aria-selected={sel} tabIndex={sel ? 0 : -1} title={`${m.label}, ${clock(m.at)}`} onClick={() => pick(m)}
      className={cx(m.source === "you" && "you", m.files.length > 0 && "changed", !!m.undone && "undone", on !== null && m.id > on && "future", sel && "on")}><span className="ic"><MoveIcon move={m} size={15} /></span><span className="t">{m.label}</span></button>; })}
  </div>;
}

export function TimeSide({ timeline, on, pick }: { timeline?: Timeline; on: number | null; pick: (m: Move) => void }) {
  let day = "";
  return <><header className="lab">Time machine</header><div className="ide-scroll">
    {[...(timeline?.moves || [])].reverse().map((m) => {
      const d = new Date(m.at * 1000).toDateString(), head = d !== day; day = d;
      return <React.Fragment key={m.id}>{head && <div className="lab" style={{ padding: "8px 14px 6px" }}>{d === new Date().toDateString() ? "Today" : new Date(m.at * 1000).toLocaleDateString([], { month: "short", day: "numeric" })}</div>}
        <button className={cx("item edge", m.id === on && "on")} style={{ height: 34, padding: "0 14px", gap: 9, opacity: m.undone ? 0.5 : 1, color: m.id !== on && !m.files.length ? "#7c7c84" : undefined }} onClick={() => pick(m)} title={clock(m.at)}>
          <MoveIcon move={m} /><span className="cut grow" style={{ textDecoration: m.undone ? "line-through" : undefined }}>{m.label}</span></button></React.Fragment>;
    })}
    {!timeline?.moves.length && <div className="mute" style={{ padding: "0 14px" }}>Nothing yet.</div>}
  </div></>;
}

const who = (m: Move) => m.source === "ai" ? m.actor || "The AI" : "You";
function title(m: Move) {
  const f = m.files[0], one = m.files.length === 1;
  if (one && m.kind !== "undo" && m.kind !== "race") return `${who(m)} ${f.status === "D" ? "deleted" : f.status === "A" ? "created" : "changed"} ${base(f.path)}`;
  return m.label;
}

export function Past({ pid, move, path, setPath, busyAi }: { pid: string; move?: Move; path?: string; setPath: (p: string) => void; busyAi: boolean }) {
  const { undo, busy } = useUndo(pid);
  const file = move && (move.files.find((f) => f.path === path) || move.files[0]);
  const { data } = useApi<{ before: string | null; after: string | null; binary?: boolean }>(file ? `/ide/${pid}/moves/${move!.id}/file?path=${encodeURIComponent(file.path)}` : null);
  if (!move) return <Empty title="That moment is gone" />;
  const off = busy || busyAi || !!move.undone, why = busyAi ? "Stop the AI first" : undefined;
  return <>
    <div className="row" style={{ minHeight: 64, padding: "10px 18px", borderBottom: "1px solid var(--border)", gap: 16, flexShrink: 0 }}>
      <div className="grow"><div className="cut" style={{ fontSize: 14, fontWeight: 600 }}>{title(move)}</div>
        <div className="mute cut">{move.undone ? "Undone. " : ""}{move.data.command ? <>With <span className="mono" style={{ fontSize: 12 }}>{move.data.command}</span>, at {clock(move.at)}</> : clock(move.at)}</div></div>
      {!!move.files.length && <div className="row" style={{ flexShrink: 0 }}>
        <button className="btn w" style={{ height: 32 }} disabled={off} title={why || "Put everything back to just before this"} onClick={() => undo(move, "from")}>Undo from here</button>
        <button className="btn" style={{ height: 32 }} disabled={off} title={why || "Undo this and keep everything after it"} onClick={() => move.files.length > 1 && file ? undo(move, "file", file.path) : undo(move, "move")}>{move.files.length > 1 || file?.status === "D" ? "Just this file" : "Just this change"}</button></div>}
    </div>
    {move.files.length > 1 && <div className="ide-tabs" role="tablist" aria-label="Files in this change">{move.files.map((f) => <button key={f.path} role="tab" aria-selected={f === file} className="ide-tab" style={{ paddingRight: 14 }} onClick={() => setPath(f.path)} title={f.path}>
      <File size={13} strokeWidth={1.5} /><span className="cut">{base(f.path)}</span><span className="mono dim" style={{ fontSize: 11 }}>{f.status}</span></button>)}</div>}
    {!file ? <Empty title={move.label}>No files changed here.</Empty> : data?.binary ? <Empty title={base(file.path)}>This isn't a text file, but you can still undo it.</Empty> :
      data && <Compare path={file.path} before={data.before || ""} after={data.after || ""} />}
  </>;
}
