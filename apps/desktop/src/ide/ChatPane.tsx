import React, { useEffect, useRef, useState } from "react";
import { BadgeCheck, History, Loader, MousePointerClick, Plus, X } from "lucide-react";
import { api, Approval, AtlasEvent, Model, Provider, subscribe, useApi } from "../api";
import { Markdown, PathBase } from "../components/Markdown";
import { useAction } from "../components/ui";
import { aiName, backupFor, Move, Pick, POINTED, Timeline } from "./model";
import { AiPicker, Composer, Drop, Ib, MoveIcon } from "./parts";
import { usePrefs } from "./prefs";

interface Msg { id: string; role: "user" | "assistant"; content: string; status: string; task_id?: string; data: Record<string, any> }
interface Conv { id: string; title: string; config: Record<string, any>; updated_at: number; messages?: Msg[] }

/** What the AI is doing this second, from its live events. */
function useNow(taskIds: string[]) {
  const [now, setNow] = useState<Record<string, { say?: string; doing?: string }>>({});
  const ids = taskIds.join();
  useEffect(() => subscribe((m) => {
    if (m.kind !== "event" || !m.event?.task_id || !ids.includes(m.event.task_id)) return;
    const e = m.event as AtlasEvent, id = e.task_id!, d = e.data || {};
    const set = (v: { say?: string; doing?: string }) => setNow((n) => ({ ...n, [id]: { ...n[id], ...v } }));
    if (e.type === "tool_call") {
      const a = d.args || {}, file = String(a.file_path || a.path || "").split("/").pop();
      set({ doing: a.command ? `Running ${String(a.command).split(/\s+/).slice(0, 3).join(" ").slice(0, 40)}` : file ? `Working on ${file}` : "Working" });
    } else if (e.type === "tool_result") set({ doing: "Thinking" });
    else if (e.type === "agent_message" && d.text) set({ say: String(d.text), doing: "Thinking" });
    else if (e.type === "proof_started") set({ doing: d.attempt > 1 ? "Trying the app again" : "Opening the app to prove it" });
    else if (e.type === "handoff") set({ say: `${d.from} stopped, so ${d.to} is finishing this.`, doing: "Thinking" });
    else if (e.type === "waiting_for_workspace") set({ doing: "Waiting for the other AI to finish" });
  }), [ids]);
  return now;
}

function Ask({ a }: { a: Approval }) {
  const { busy, run } = useAction();
  const [text, setText] = useState("");
  const answer = (v: string) => run(a.id, () => api(`/approvals/${a.id}/answer`, { body: { answer: v } }));
  const decide = (approved: boolean) => run(a.id, () => api(`/approvals/${a.id}`, { body: { approved } }));
  const box = { border: "1px solid #fff", padding: 12, margin: "10px 0" };
  if (a.kind === "user_question") return <div style={box}>
    <b>{a.payload.question}</b>
    <div style={{ display: "grid", gap: 6, marginTop: 10 }}>{(a.payload.choices || []).map((c: string) => <button key={c} className="btn" disabled={!!busy} onClick={() => answer(c)}>{c}</button>)}
      <form onSubmit={(e) => { e.preventDefault(); if (text.trim()) void answer(text.trim()); }}><input aria-label="Your answer" placeholder="Type an answer" value={text} onChange={(e) => setText(e.target.value)} /></form></div></div>;
  return <div style={box}>
    <b>{a.kind === "command" ? "Run this command?" : "Is this OK?"}</b>
    <div className="mono mute" style={{ fontSize: 12, margin: "8px 0 12px", overflowWrap: "anywhere" }}>{a.payload.command || a.payload.message || a.payload.reason || a.kind.replace(/_/g, " ")}</div>
    <div className="row" style={{ gap: 0 }}><button className="btn w" disabled={!!busy} onClick={() => decide(true)}>Allow</button><button className="btn" disabled={!!busy} onClick={() => decide(false)}>No</button></div></div>;
}

const lines = (m: Move) => { const a = m.files.reduce((s, f) => s + f.added, 0), r = m.files.reduce((s, f) => s + f.removed, 0); return a || r ? `+${a} -${r}` : ""; };

export function ChatPane({ pid, timeline, pick, setPick, models, providers, conv, setConv, draft, setDraft, show, openProof, openFile, close, prove, setProve }: {
  pid: string; timeline?: Timeline; pick: Pick | null; setPick: (p: Pick) => void; models: Model[]; providers: Provider[]; conv: string | null; setConv: (id: string | null) => void;
  draft: string; setDraft: (t: string) => void; show: (m: Move) => void; openProof: (id: string) => void; openFile: (p: string) => void; close: () => void; prove: boolean; setProve: (v: boolean) => void;
}) {
  const { data: all = [] } = useApi<Conv[]>("/conversations", ["conversation"]);
  const { data: full, error } = useApi<Conv>(conv ? `/conversations/${conv}` : null, ["conversation", "chat"]);
  const { data: approvals = [] } = useApi<Approval[]>("/approvals", ["approval", "task"]);
  const { run } = useAction(), prefs = usePrefs();
  const [past, setPast] = useState<DOMRect | null>(null);
  const scroller = useRef<HTMLDivElement>(null), stick = useRef(true);
  const mine = all.filter((c) => c.config?.ide && c.config.project_id === pid);
  const messages = conv && full?.id === conv ? full.messages || [] : [];
  const tasks = messages.map((m) => m.task_id).filter(Boolean) as string[];
  const now = useNow(tasks);
  const busy = messages.some((m) => m.status === "running" || m.status === "streaming");
  useEffect(() => { if (error && conv) setConv(null); }, [error]);
  useEffect(() => { const el = scroller.current; if (el && stick.current) el.scrollTop = el.scrollHeight; }, [full, timeline, now, approvals]);
  const send = (text: string) => run("send", async () => {
    if (!pick) throw new Error("Pick an AI first.");
    const config = { mode: "model", ...pick, project_id: pid, ide: true, prove, backup: backupFor(pick, models, providers, prefs.backup) || null };
    let id = conv;
    if (!id) { id = (await api<Conv>("/conversations", { body: { config } })).id; setConv(id); }
    setDraft(""); stick.current = true;
    try { await api(`/conversations/${id}/messages`, { body: { content: text, config } }); } catch (e) { setDraft(text); throw e; }
  });
  return <>
    <header><span className="grow cut">{full && conv ? full.title : aiName(pick, providers, models)}</span>
      <Ib label="New chat" onClick={() => { setConv(null); setDraft(""); }}><Plus size={15} strokeWidth={1.6} /></Ib>
      <Ib label="Past chats" onClick={(e) => setPast(e.currentTarget.getBoundingClientRect())} disabled={!mine.length}><History size={15} strokeWidth={1.6} /></Ib>
      <Ib label="Hide chat" onClick={close}><X size={15} strokeWidth={1.6} /></Ib></header>
    {past && <Drop at={past} onClose={() => setPast(null)} label="Past chats">{mine.map((c) => <button key={c.id} className={`item ${c.id === conv ? "on" : ""}`} onClick={() => { setConv(c.id); setPast(null); }}><span className="cut">{c.title}</span></button>)}</Drop>}
    <PathBase.Provider value={{ projectId: pid }}>
    <div className="ide-scroll" ref={scroller} style={{ padding: "16px 14px 4px", overflowAnchor: "none" }} aria-live="polite" onScroll={(e) => { const t = e.currentTarget; stick.current = t.scrollHeight - t.scrollTop - t.clientHeight < 60; }}>
      {!messages.length && !conv && <div className="mute" style={{ lineHeight: 1.6 }}>Say what you want changed. Every step is saved, so you can undo any of it.</div>}
      {messages.map((m) => {
        if (m.role === "user") { const [text, about] = m.content.split(POINTED); return <div key={m.id} className="say selectable">{text}{about && <span className="mono"><MousePointerClick size={11} style={{ display: "inline", marginRight: 6 }} />{about.split("\n")[0]}</span>}</div>; }
        const steps = (timeline?.moves || []).filter((x) => x.task_id && x.task_id === m.task_id && x.source === "ai");
        const live = m.status === "running" || m.status === "streaming", n = m.task_id ? now[m.task_id] : undefined;
        const waiting = approvals.filter((a) => a.task_id === m.task_id);
        return <div key={m.id} style={{ padding: "10px 0 16px" }}>
          {live && n?.say && <Markdown text={n.say.slice(0, 1200)} />}
          {steps.map((s) => {
            const go = s.data.proof ? () => openProof(s.data.proof) : s.files.length === 1 && s.files[0].status !== "D" ? () => openFile(s.files[0].path) : s.files.length ? () => show(s) : undefined;
            const inside = <><MoveIcon move={s} /><span className="cut">{s.label}</span><span className="mono">{s.data.failed ? "failed" : lines(s)}</span></>;
            return go ? <button key={s.id} className="step" onClick={go}>{inside}</button> : <div key={s.id} className="step" title={s.data.command}>{inside}</div>;
          })}
          {waiting.map((a) => <Ask key={a.id} a={a} />)}
          {live && !waiting.length && <div className="step now"><Loader size={14} className="animate-spin" /><span className="cut">{n?.doing || "Starting"}</span></div>}
          {!live && m.content && <Markdown text={m.content} />}
          {m.status === "stopped" && <div className="mute">Stopped.</div>}
        </div>;
      })}
    </div></PathBase.Provider>
    <Composer label="Message" placeholder="Ask for a change" draft={draft} onDraft={setDraft} busy={busy} onSend={send} onStop={() => run("stop", () => api(`/conversations/${conv}/stop`, { body: {} }))}>
      <AiPicker value={pick} onChange={setPick} models={models} providers={providers} />
      <button type="button" className="pick" aria-pressed={prove} style={{ color: prove ? "#fff" : undefined }} title={prove ? "It isn't done until your app is seen working. Click to turn off." : "Proof is off. Click to turn on."} onClick={() => setProve(!prove)}>
        <BadgeCheck size={14} strokeWidth={1.7} />{prove ? "Prove it" : "No proof"}</button>
    </Composer>
  </>;
}
