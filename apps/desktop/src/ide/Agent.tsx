import React, { useState } from "react";
import { BadgeCheck, Folder, FolderOpen } from "lucide-react";
import { api, Model, pickFolder, Project, Provider } from "../api";
import { useAction } from "../components/ui";
import { backupFor, Pick } from "./model";
import { AiPicker, Composer } from "./parts";
import { usePrefs } from "./prefs";

/** Say what you want. Atlas makes the folder, adds the project and the AI starts building in it. */
export function AgentPage({ projects, models, providers, pick, setPick, opened, started, prove, setProve }: {
  projects: Project[]; models: Model[]; providers: Provider[]; pick: Pick | null; setPick: (p: Pick) => void; opened: (id: string) => void; started: (id: string, conversation: string) => void; prove: boolean; setProve: (v: boolean) => void;
}) {
  const [draft, setDraft] = useState(""), prefs = usePrefs();
  const { busy, run } = useAction();
  const make = (prompt: string) => run("new", async () => {
    if (!pick) throw new Error("Pick an AI first.");
    const r = await api<{ project: Project; conversation: string }>("/ide/new", { body: { prompt, ...pick, backup: backupFor(pick, models, providers, prefs.backup) || null, prove } });
    started(r.project.id, r.conversation);
  });
  const open = () => run("open", async () => {
    const path = await pickFolder({ message: "Choose a project folder" });
    if (!path) return;
    const had = projects.find((p) => p.path === path.replace(/\/$/, ""));
    opened(had ? had.id : (await api<Project>("/projects", { body: { path } })).id);
  });
  const here = projects.filter((p) => p.exists);
  return <div className="agent">
    <h1>What do you want to make?</h1>
    <Composer label="What do you want to make?" placeholder="A habit tracker with streaks, a site for my band, a game like Snake" autoFocus draft={draft} onDraft={setDraft} onSend={make} disabled={!!busy}>
      <AiPicker value={pick} onChange={setPick} models={models} providers={providers} up={false} />
      <button type="button" className="pick" aria-pressed={prove} style={{ color: prove ? "#fff" : undefined }} onClick={() => setProve(!prove)} title={prove ? "It isn't done until the app is seen working. Click to turn off." : "Proof is off. Click to turn on."}><BadgeCheck size={14} strokeWidth={1.7} />{prove ? "Prove it" : "No proof"}</button>
    </Composer>
    <div className="mute" style={{ marginTop: 12, minHeight: 20 }} role="status">{busy === "new" ? "Making the project" : "Atlas makes the project and starts building."}</div>
    <div style={{ width: "min(680px, 100%)", marginTop: 44 }}>
      <div className="row" style={{ borderBottom: "1px solid #29292d", paddingBottom: 6 }}><span className="lab grow">Your projects</span><button className="btn" style={{ height: 26 }} onClick={open} disabled={!!busy}><FolderOpen size={13} />Open a folder</button></div>
      {here.slice(0, 40).map((p) => <button key={p.id} className="item" style={{ height: 38, padding: "0 8px", borderBottom: "1px solid var(--border)", gap: 10 }} onClick={() => opened(p.id)} title={p.path}><Folder size={14} strokeWidth={1.5} /><b className="cut" style={{ flexShrink: 0 }}>{p.name}</b><span className="dim cut grow" style={{ textAlign: "right", fontSize: 12.5 }}>{p.path}</span></button>)}
      {!here.length && <div className="mute" style={{ padding: "12px 8px" }}>None yet.</div>}
    </div>
  </div>;
}
