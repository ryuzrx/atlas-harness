import React, { useEffect, useState } from "react";
import { BadgeCheck, File } from "lucide-react";
import { ago, Model, Provider, useApi } from "../api";
import { Markdown } from "../components/Markdown";
import { cx, useAction, useToast } from "../components/ui";
import { Compare } from "./Code";
import { backupFor, base, ide, Pick, Race, RaceSide, VERDICT } from "./model";
import { AiPicker, Composer, Empty } from "./parts";

const STATE = { running: "Building", ready: "Pick one", kept: "Kept one", dropped: "Dropped" };

export function RaceSideBar({ pid, races, on, open, pick, models, providers }: { pid: string; races: Race[]; on?: string; open: (r: Race) => void; pick: Pick | null; models: Model[]; providers: Provider[] }) {
  const [draft, setDraft] = useState(""), [a, setA] = useState<Pick | null>(pick), [b, setB] = useState<Pick | null>(null);
  const { run, busy } = useAction();
  useEffect(() => { if (!a && pick) setA(pick); }, [pick]);
  useEffect(() => { if (!b && a) setB(backupFor(a, models, providers) || a); }, [a, models, providers]);
  const go = (prompt: string) => run("r", async () => { if (!a || !b) throw new Error("Pick two AIs first."); const r = await ide<Race>(pid, "/races", { prompt, models: [a, b] }); setDraft(""); open(r); });
  return <><header className="lab">AI race</header>
    <Composer label="What should they build?" placeholder="What should they both build?" draft={draft} onDraft={setDraft} onSend={go} disabled={!!busy || !a || !b} />
    <div className="row" style={{ padding: "0 8px 12px", gap: 2 }}><AiPicker value={a} onChange={setA} models={models} providers={providers} remember={false} up={false} /><span className="dim">vs</span><AiPicker value={b} onChange={setB} models={models} providers={providers} remember={false} up={false} /></div>
    <div className="ide-scroll">{races.map((r) => <button key={r.id} onClick={() => open(r)} style={{ display: "block", width: "100%", textAlign: "left", padding: "10px 14px", ...(r.id === on ? { background: "#1b1b1e", boxShadow: "inset 2px 0 0 #fff" } : {}) }}>
      <div className="cut" style={{ fontWeight: 600, color: r.id === on ? "#fff" : "#a5a5ac" }}>{r.prompt}</div><div className="row mute" style={{ justifyContent: "space-between", fontSize: 12.5, marginTop: 3 }}><span className={r.status === "running" ? "live" : ""}>{r.status === "kept" ? `Kept ${r.data.sides[(r.data.kept || "a") as "a"].name}` : STATE[r.status]}</span><span>{ago(r.created_at)}</span></div></button>)}
      {!races.length && <div className="mute" style={{ padding: "0 14px", lineHeight: 1.5 }}>Two AIs build the same thing in separate copies. You keep the better one. Your files don't change until you pick.</div>}</div></>;
}

function Side({ pid, race, id, s, openProof }: { pid: string; race: Race; id: "a" | "b"; s: RaceSide; openProof: (id: string) => void }) {
  const [path, setPath] = useState<string>();
  const { busy, run } = useAction(), toast = useToast();
  const file = s.files?.find((f) => f.path === path) || s.files?.[0];
  const { data } = useApi<{ before: string; after: string }>(file && ["ready", "running", "kept"].includes(race.status) ? `/ide/${pid}/races/${race.id}/file?side=${id}&path=${encodeURIComponent(file.path)}` : null);
  const over = race.status === "kept" || race.status === "dropped", building = s.status === "running" || s.status === "proving";
  const keep = () => run("k", async () => { const r = await ide<{ files: string[]; conflicts: string[] }>(pid, `/races/${race.id}/finish`, { keep: id });
    if (r.conflicts.length) toast(`${r.conflicts.map(base).join(", ")} changed while they raced, so ${r.conflicts.length === 1 ? "it was" : "they were"} left alone.`, "bad"); else toast(`Kept ${s.name}'s version.`, "ok"); });
  const sum = (k: "added" | "removed") => (s.files || []).reduce((n, f) => n + f[k], 0);
  return <section aria-label={s.name}>
    <div style={{ padding: "18px 18px 14px", borderBottom: "1px solid var(--border)" }}>
      <div className="row"><div className="grow cut" style={{ fontSize: 15, fontWeight: 600, color: over && race.data.kept !== id ? "#7c7c84" : "#fff" }}>{s.name}</div>
        {over ? race.data.kept === id && <span className="lab" style={{ color: "#fff" }}>Kept</span> : <button className="btn w" style={{ height: 32 }} disabled={building || !s.files?.length || !!busy} onClick={keep}>Keep this one</button>}</div>
      <div className="row mute" style={{ gap: 14, marginTop: 8, minHeight: 22 }}>
        {building ? <span className="live">{s.status === "proving" ? "Trying it in your app" : "Building"}</span> : <>
          {s.proof ? <button className="row" style={{ gap: 6, color: "#fff" }} onClick={() => openProof(s.proof!.id)} title={s.proof.reason}><BadgeCheck size={14} />{VERDICT[s.proof.status]}</button> : <span>{s.status === "failed" ? "Didn't finish" : s.files?.length ? "Built" : "Changed nothing"}</span>}
          {s.seconds !== undefined && <span>{Math.round(s.seconds)} s</span>}{!!s.files?.length && <span className="mono" style={{ fontSize: 12 }}>+{sum("added")} -{sum("removed")}</span>}</>}</div>
      {s.summary && <div style={{ maxHeight: 110, overflowY: "auto" }}><Markdown text={s.summary} /></div>}
    </div>
    {!!s.files?.length && <div className="ide-tabs" role="tablist" aria-label={`Files from ${s.name}`}>{s.files.map((f) => <button key={f.path} role="tab" aria-selected={f === file} className="ide-tab" style={{ paddingRight: 14 }} title={f.path} onClick={() => setPath(f.path)}><File size={13} strokeWidth={1.5} /><span className="cut">{base(f.path)}</span></button>)}</div>}
    {file && data ? <Compare path={file.path} before={data.before} after={data.after} /> : <Empty title="">{building && !s.files ? "Working in its own copy of your project." : null}</Empty>}
  </section>;
}

export function RaceView({ pid, race, openProof }: { pid: string; race?: Race; openProof: (id: string) => void }) {
  const { run } = useAction();
  if (!race) return <Empty title="That race is gone" />;
  const over = race.status === "kept" || race.status === "dropped";
  return <><div className="row" style={{ minHeight: 40, padding: "6px 18px", gap: 12, borderBottom: "1px solid var(--border)" }}><b className="grow cut">{race.prompt}</b>{!over && <button className="btn" style={{ height: 24 }} onClick={() => run("d", () => ide(pid, `/races/${race.id}/finish`, {}))}>Keep neither</button>}</div>
    <div className={cx("race")}>{(["a", "b"] as const).map((k) => race.data.sides[k] && <Side key={k} id={k} pid={pid} race={race} s={race.data.sides[k]} openProof={openProof} />)}</div></>;
}
