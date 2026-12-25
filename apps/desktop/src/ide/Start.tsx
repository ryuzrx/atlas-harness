import React, { useEffect, useState } from "react";
import "./ide.css";
import { Check } from "lucide-react";
import { api, hasTrafficLights, openExternal, Provider, useApi } from "../api";
import { isConnected, Preset } from "../components/Endpoints";
import { AtlasMark } from "../components/Logo";
import { cx, useAction } from "../components/ui";
import { LegalDoc, LegalDocId, LEGAL_VERSION } from "../components/Welcome";
import { useStore } from "../store";

const HELP: Record<string, string> = { claude_code: "https://docs.claude.com/en/docs/claude-code/overview", codex_cli: "https://github.com/openai/codex" };

/** The one screen shown the first time: find the coding AIs on this computer, agree to the terms, go. */
export function Start() {
  const { settings, saveSettings, go } = useStore();
  const { data: meta } = useApi<{ provider_presets: Preset[] }>("/meta");
  const { data: providers = [] } = useApi<Provider[]>("/providers", ["provider"]);
  const [found, setFound] = useState<Record<string, { ok: boolean; version?: string }>>({});
  const [agree, setAgree] = useState(false), [doc, setDoc] = useState<LegalDocId | null>(null);
  const { busy, run } = useAction();
  const again = !!settings?.["onboarding.completed"];
  const coders = (meta?.provider_presets || []).filter((p) => p.kind === "claude_code" || (p.kind === "codex_cli" && !p.config?.oss));
  useEffect(() => { for (const p of coders) void api("/providers/test-config", { body: { kind: p.kind, config: p.config || {} } }).then((r) => setFound((f) => ({ ...f, [p.id]: r })), () => setFound((f) => ({ ...f, [p.id]: { ok: false } }))); }, [coders.length]);
  const start = () => run("start", async () => {
    for (const p of coders) if (found[p.id]?.ok && !isConnected(p, providers)) await api("/providers", { body: { kind: p.kind, name: p.label, config: p.config || {} } });
    await saveSettings({ "onboarding.completed": true, "legal.acknowledged": LEGAL_VERSION });
    go({ name: "ide" });
  });
  const none = coders.length > 0 && coders.every((p) => found[p.id] && !found[p.id].ok && !isConnected(p, providers));
  return <div className="ide" style={{ zIndex: 80, gridTemplate: "36px minmax(0, 1fr) / minmax(0, 1fr)" }} role="dialog" aria-modal="true" aria-label="Welcome to Atlas IDE">
    <div className={cx("drag", hasTrafficLights() && "native")} />
    <div className="agent"><div style={{ width: "min(520px, 100%)" }}>
      <div className="row" style={{ gap: 12, marginBottom: 28, color: "#fff" }}><AtlasMark size={22} /><b style={{ fontSize: 18 }}>{again ? "The terms changed" : "Atlas IDE"}</b></div>
      {!again && <><div className="lab" style={{ paddingBottom: 8, borderBottom: "1px solid #29292d" }}>AIs on this computer</div>
        {coders.map((p) => { const f = found[p.id]; const ok = f?.ok || isConnected(p, providers); return <div key={p.id} className="row" style={{ height: 40, borderBottom: "1px solid var(--border)", gap: 10 }}><b className="grow">{p.label}</b>
          {!f ? <span className="mute live">Looking</span> : ok ? <span className="row" style={{ gap: 6 }}><Check size={14} />Ready</span> : <button className="btn" style={{ height: 26 }} onClick={() => openExternal(HELP[p.kind])}>How to get it</button>}</div>; })}
        {none && <div className="mute" style={{ paddingTop: 12, lineHeight: 1.5 }}>You can start without them and connect any other AI in Models.</div>}</>}
      <div className="lab" style={{ paddingBottom: 8, borderBottom: "1px solid #29292d", marginTop: again ? 0 : 28 }}>Before you start</div>
      <ul className="mute" style={{ margin: "12px 0", paddingLeft: 18, lineHeight: 1.65, listStyle: "disc" }}>
        <li>AI can be wrong. Look at what it changed.</li><li>AIs can edit files and run commands in projects you open here.</li><li>What you send goes to the AI you pick, under that company's terms, and may cost money.</li><li>Atlas is free, comes with no warranty, and isn't part of any AI company. Models you download have their own licenses.</li></ul>
      <label className="row" style={{ gap: 9, margin: "18px 0 22px", color: "#fff" }}><input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} style={{ accentColor: "#fff" }} /><span>I accept the <button type="button" style={{ textDecoration: "underline", textUnderlineOffset: 2 }} onClick={() => setDoc("terms")}>Terms of Use</button> and <button type="button" style={{ textDecoration: "underline", textUnderlineOffset: 2 }} onClick={() => setDoc("privacy")}>Privacy Policy</button></span></label>
      <button className="btn w big" disabled={!agree || !!busy || !settings} onClick={start}>{busy ? "Starting" : "Start"}</button>
    </div></div>
    <LegalDoc doc={doc} onClose={() => setDoc(null)} />
  </div>;
}
