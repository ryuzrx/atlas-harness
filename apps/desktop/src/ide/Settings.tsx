// Settings for Atlas IDE. Only what does something here is listed; tests/test_ide.py and tests/idePrefs.test.mjs hold it to that.
import React, { useEffect, useMemo, useState } from "react";
import { X } from "lucide-react";
import { api, isNative, Model, nativeCall, openExternal, pickFolder, Provider, useApi } from "../api";
import { ConnectForm, isConnected, Preset } from "../components/Endpoints";
import { HooksPanel, SkillsPanel } from "../components/ExtensionsSettings";
import { McpIntegrations } from "../components/McpIntegrations";
import { ModelFolder } from "../components/ModelFolder";
import { cx, useAction, useToast } from "../components/ui";
import { LegalDoc, LegalDocId } from "../components/Welcome";
import { useStore } from "../store";
import { aiName, Pick, usable } from "./model";
import { AiPicker, Ib } from "./parts";
import { Action, ACTIONS, combo, isMac, readPrefs, showKeys } from "./prefs";

interface Item { label: string; hint?: string; words?: string; tall?: boolean; ctl: React.ReactNode }
const START = "atlas_ide_settings";

function Pickone({ label, value, options, set }: { label: string; value: string | number; options: [string | number, string][]; set: (v: any) => void }) {
  const list = options.some(([v]) => String(v) === String(value)) ? options : [...options, [value, String(value)] as [string | number, string]];
  return <select aria-label={label} value={String(value)} onChange={(e) => set(list.find(([v]) => String(v) === e.target.value)![0])}>{list.map(([v, l]) => <option key={String(v)} value={String(v)}>{l}</option>)}</select>;
}
const Switch = ({ label, on, set }: { label: string; on: boolean; set: (v: boolean) => void }) => <button className="switch" role="switch" aria-checked={on} aria-label={label} onClick={() => set(!on)} />;
const Size = ({ label, value, min, max, set, unit = "" }: { label: string; value: number; min: number; max: number; set: (n: number) => void; unit?: string }) => <div className="step2" role="group" aria-label={label}>
  <button aria-label={`Less, ${label}`} disabled={value <= min} onClick={() => set(Math.max(min, value - 1))}>−</button><span aria-live="polite">{value}{unit}</span><button aria-label={`More, ${label}`} disabled={value >= max} onClick={() => set(Math.min(max, value + 1))}>+</button></div>;
function Typed({ label, value, set, placeholder, mono }: { label: string; value: string; set: (v: string) => void; placeholder?: string; mono?: boolean }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const done = () => { if (v.trim() !== value) set(v.trim()); };
  return <input aria-label={label} className={mono ? "mono" : undefined} value={v} placeholder={placeholder} onChange={(e) => setV(e.target.value)} onBlur={done} onKeyDown={(e) => { if (e.key === "Enter") done(); }} />;
}
function Lines({ label, value, set }: { label: string; value: string[]; set: (v: string[]) => void }) {
  const was = value.join("\n"), [v, setV] = useState(was);
  useEffect(() => setV(was), [was]);
  return <><textarea aria-label={label} spellCheck={false} value={v} onChange={(e) => setV(e.target.value)} />
    <div style={{ marginTop: 8 }}><button className="btn" disabled={v === was} onClick={() => set(v.split("\n").map((x) => x.trim()).filter(Boolean))}>Save list</button></div></>;
}
function Keys({ action, value, taken, set }: { action: Action; value: string; taken: (k: string) => string | undefined; set: (k: string) => void }) {
  const [live, setLive] = useState(false), toast = useToast();
  useEffect(() => {
    if (!live) return;
    const h = (e: KeyboardEvent) => {
      e.preventDefault(); e.stopImmediatePropagation();
      if (e.key === "Escape") { setLive(false); return; }
      const k = combo(e);
      if (!k) return;
      const other = taken(k);
      if (other) toast(`${showKeys(k)} is already ${other}.`, "bad"); else set(k);
      setLive(false);
    };
    const off = () => setLive(false);
    window.addEventListener("keydown", h, true); window.addEventListener("mousedown", off, true);
    return () => { window.removeEventListener("keydown", h, true); window.removeEventListener("mousedown", off, true); };
  }, [live]);
  return <button className={cx("keys", live && "live2")} aria-label={`${ACTIONS[action].label}, ${showKeys(value)}. Change`} onClick={() => setLive(true)}>{live ? "Press the keys" : showKeys(value)}</button>;
}

function WebSearch() {
  const { data, reload } = useApi<{ connected: boolean }>("/integrations/web-search", ["settings"]);
  const [key, setKey] = useState(""), { busy, run } = useAction();
  const save = () => run("w", async () => { await api("/integrations/web-search", { method: "PUT", body: { api_key: key } }); setKey(""); await reload(); }, "Connected");
  return <form className="row" style={{ gap: 8 }} onSubmit={(e) => { e.preventDefault(); void save(); }}>
    <input type="password" autoComplete="new-password" aria-label="Tavily key" placeholder={data?.connected ? "Connected. Paste a new key to replace it" : "Tavily key"} value={key} onChange={(e) => setKey(e.target.value)} />
    <button className="btn" disabled={!key.trim() || !!busy}>Connect</button>
    {data?.connected ? <button type="button" className="btn" disabled={!!busy} onClick={() => run("w", async () => { await api("/integrations/web-search", { method: "DELETE" }); await reload(); })}>Disconnect</button>
      : <button type="button" className="btn" onClick={() => openExternal("https://tavily.com/")}>Get a key</button>}</form>;
}

function Connections({ providers, models }: { providers: Provider[]; models: Model[] }) {
  const { data: meta } = useApi<{ provider_presets: Preset[] }>("/meta");
  const { run, busy } = useAction(), toast = useToast();
  const [add, setAdd] = useState("");
  const left = (meta?.provider_presets || []).filter((p) => !isConnected(p, providers)), preset = left.find((p) => p.id === add);
  return <>
    {providers.map((p) => { const n = models.filter((m) => m.provider_id === p.id && m.name && !m.error).length, bad = p.status === "failed" || p.status === "unavailable";
      return <div className="pref" key={p.id}><div><b>{p.name}</b><p>{!p.enabled ? "Off" : bad ? p.last_error || "Can't be reached" : n ? `${n} ${n === 1 ? "model" : "models"}` : "No models yet"}</p></div>
        <div className="ctl"><button className="btn" disabled={!!busy || !p.enabled} onClick={() => run("t" + p.id, async () => { const h = await api<{ ok: boolean; error?: string }>(`/providers/${p.id}/test`, { body: {} }); toast(h.ok ? `${p.name} works` : h.error || "Can't be reached", h.ok ? "ok" : "bad"); })}>{busy === "t" + p.id ? "Checking" : "Check"}</button>
          <button className="btn" disabled={!!busy} onClick={() => { if (window.confirm(`Remove ${p.name}? Any key saved for it is deleted too.`)) void run("r", () => api(`/providers/${p.id}`, { method: "DELETE" })); }}>Remove</button>
          <Switch label={`Use ${p.name}`} on={!!p.enabled} set={(v) => void run("e", () => api(`/providers/${p.id}`, { method: "PATCH", body: { enabled: v ? 1 : 0 } }))} /></div></div>; })}
    <div className="pref"><div><b>Add an AI</b><p>{preset?.note || "Claude Code, Codex, local models, or any service you have a key for."}</p></div><div className="ctl">
      <select aria-label="Add an AI" value={add} onChange={(e) => setAdd(e.target.value)}><option value="">Pick one</option>{left.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</select></div></div>
    {preset && <div style={{ padding: "14px 0" }}><ConnectForm key={preset.id} preset={preset} compact onConnected={() => setAdd("")} /></div>}
  </>;
}

export function IdeSettings({ pick, setPick, models, providers, close, code, plugins, unsaved }: { plugins: boolean; unsaved: number; pick: Pick | null; setPick: (p: Pick) => void; models: Model[]; providers: Provider[]; close: () => void; code?: (command: string) => void }) {
  const { settings, saveSettings } = useStore(), toast = useToast(), { run } = useAction();
  const { data: about } = useApi<{ version: string; schema: number; data_dir: string }>("/health");
  const { data: mcp, reload } = useApi<any>("/mcp", ["settings"]);
  const [on, setOn] = useState(() => localStorage.getItem(START) || "Editor"), [q, setQ] = useState(""), [doc, setDoc] = useState<LegalDocId | null>(null), [busyMcp, setBusyMcp] = useState(false);
  useEffect(() => localStorage.setItem(START, on), [on]);
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === "Escape" && !document.querySelector('[role="dialog"][aria-modal="true"], .drop')) close(); };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);
  const p = useMemo(() => readPrefs(settings), [settings]);
  if (!settings) return null;
  const set = (k: string) => (v: any) => void saveSettings({ [k]: v }).catch((e) => toast(e.message, "bad"));
  const sw = (label: string, k: string) => <Switch label={label} on={!!settings[k]} set={set(k)} />;
  const one = (label: string, k: string, options: [string | number, string][]) => <Pickone label={label} value={settings[k]} options={options} set={set(k)} />;
  const ais = usable(models, providers), backup = typeof p.backup === "string" ? p.backup : JSON.stringify(p.backup);
  const own = settings["ide.shortcuts"] || {}, always: string[] = settings["permissions.always_allow"] || [];
  const minutes = (list: number[]) => list.map((s) => [s, s < 60 ? `${s} seconds` : s < 3600 ? `${s / 60} minute${s === 60 ? "" : "s"}` : `${s / 3600} hour${s === 3600 ? "" : "s"}`] as [number, string]);
  const exportAll = () => { const { ["integrations.mcp_servers"]: _secret, ...rest } = settings; const url = URL.createObjectURL(new Blob([JSON.stringify(rest, null, 2)], { type: "application/json" })); const a = document.createElement("a"); a.href = url; a.download = "atlas-settings.json"; a.click(); URL.revokeObjectURL(url); };

  const all: [string, Item[]][] = [
    ["Editor", [
      { label: "Text size", ctl: <Size label="Text size" value={p.fontSize} min={9} max={28} set={set("ide.font_size")} /> },
      { label: "Tab size", hint: "For files that don't show their own yet.", words: "indent spaces", ctl: <Pickone label="Tab size" value={p.tabSize} options={[[2, "2 spaces"], [4, "4 spaces"], [8, "8 spaces"]]} set={set("ide.tab_size")} /> },
      { label: "Wrap long lines", words: "word wrap", ctl: <Switch label="Wrap long lines" on={p.wrap} set={set("ide.word_wrap")} /> },
      { label: "Save by itself", hint: "A second after you stop typing.", words: "autosave auto save", ctl: <Switch label="Save by itself" on={p.autosave} set={set("ide.autosave")} /> },
      { label: "Terminal text size", ctl: <Size label="Terminal text size" value={p.termSize} min={9} max={28} set={set("ide.terminal_font_size")} /> },
      ...(plugins ? [{ label: "VS Code editor and plugins", hint: "Turn it off for the small built-in editor. That has no plugins and takes far less memory.", words: "ram memory light extensions", ctl: <Switch label="VS Code editor and plugins" on={p.plugins} set={(on) => unsaved ? toast("Save your open files first.", "bad") : set("ide.plugins")(on)} /> }] : []),
      ...(code ? [{ label: "Plugins", hint: "Find, add and remove VS Code plugins. They come from Open VSX.", words: "extensions vs code marketplace", ctl: <button className="btn" onClick={() => code("workbench.view.extensions")}>Open plugins</button> },
        { label: "Everything else", hint: "Every other editor setting, and the settings of your plugins.", words: "vs code advanced", ctl: <button className="btn" onClick={() => code("workbench.action.openSettings")}>Open</button> }] : []),
    ]],
    ["Window", [
      { label: "Size of everything", words: "zoom interface scale", ctl: one("Size of everything", "general.ui_scale", [[0.8, "80%"], [0.9, "90%"], [1, "100%"], [1.1, "110%"], [1.2, "120%"], [1.3, "130%"]]) },
      { label: "Less motion", words: "animation reduce", ctl: sw("Less motion", "general.reduce_motion") },
      { label: "Notifications", hint: "When an AI is done or needs you, and Atlas is in the background.", ctl: sw("Notifications", "general.notifications") },
      ...(settings["general.notifications"] ? [{ label: "Notify while Atlas is open in front too", ctl: sw("Notify while Atlas is open in front too", "general.notify_when_focused") }] : []),
    ]],
    ["AI", [
      { label: "Your AI", hint: "The one your messages go to.", words: "default model", ctl: <AiPicker value={pick} onChange={setPick} models={models} providers={providers} up={false} /> },
      { label: "If it stops partway", hint: "Another AI finishes the job, for example when you hit a limit.", words: "backup takeover handoff", ctl: <Pickone label="If it stops partway" value={backup} set={(v) => set("ide.backup")(v === "auto" || v === "off" ? v : JSON.parse(v))}
        options={[["auto", "Pick one for me"], ["off", "Just stop"], ...ais.map((m) => { const x = { provider_id: m.provider_id, model: m.name! }; return [JSON.stringify(x), aiName(x, providers, models)] as [string, string]; })]} /> },
      { label: "Prove it", hint: "A change isn't done until your app was opened, tried and filmed.", words: "proof video test", ctl: <Switch label="Prove it" on={p.prove} set={set("ide.prove")} /> },
      { label: "Carry on after a restart", hint: "Finish what was running when Atlas closed.", words: "resume", ctl: sw("Carry on after a restart", "execution.auto_resume") },
      { label: "New projects go in", words: "folder home", ctl: <><Typed label="New projects go in" value={settings["projects.home"] || ""} placeholder="~/Atlas Projects" set={set("projects.home")} />{isNative() && <button className="btn" onClick={() => void pickFolder({ message: "Where should new projects go?" }).then((d) => { if (d) set("projects.home")(d); })}>Choose</button>}</> },
      { label: "Chat text size", ctl: one("Chat text size", "chat.font_size", [["small", "Small"], ["default", "Normal"], ["large", "Large"]]) },
      { label: "Send with", words: "enter key", ctl: <Pickone label="Send with" value={p.sendWith} options={[["enter", "Enter"], ["mod_enter", isMac ? "⌘ Enter" : "Ctrl Enter"]]} set={set("chat.send_key")} /> },
      { label: "Spell check", ctl: <Switch label="Spell check" on={p.spellcheck} set={set("chat.spellcheck")} /> },
    ]],
    ["Connected AIs", [{ label: "", words: "connected providers claude codex ollama key add model", tall: true, ctl: <Connections providers={providers} models={models} /> }]],
    ["Safety", [
      { label: "When an AI runs a command", hint: "You can undo anything it changes in the project.", words: "permission approve ask", ctl: one("When an AI runs a command", "ide.commands", [["auto", "Run it"], ["ask", "Ask me first"], ["list", "Only from my list"]]) },
      ...(settings["ide.commands"] === "ask" ? [{ label: "", hint: "Claude Code and Codex ask once before they start, because they can't stop to ask partway. Claude Code can then run what's on your list." , ctl: null }] : []),
      { label: "Your list", hint: "One per line. A command counts if it starts with one of these.", words: "allowlist allowed commands", tall: true, ctl: <Lines label="Your list" value={settings["permissions.allowlist"] || []} set={set("permissions.allowlist")} /> },
      ...(always.length ? [{ label: "Always allowed", hint: "Exact commands you said yes to for good.", tall: true, ctl: <Lines label="Always allowed" value={always} set={set("permissions.always_allow")} /> }] : []),
      { label: "Internet for AI commands", hint: "Off also keeps Claude Code from browsing the web, and the proof from loading anything online.", words: "network", ctl: sw("Internet for AI commands", "execution.allow_network_in_commands") },
      { label: "Hide passwords and keys", hint: "Models you connect yourself can't open .env files, keys or certificates. Claude Code and Codex follow their own rules.", words: "secret env credential", ctl: sw("Hide passwords and keys", "permissions.block_secret_files") },
      { label: "Keep commands inside the project", hint: "Models you connect yourself can't write anywhere else on your Mac. Codex has its own version of this.", words: "sandbox", ctl: sw("Keep commands inside the project", "execution.sandbox_commands") },
    ]],
    ["Limits", [
      { label: "AIs working at once", ctl: <Size label="AIs working at once" value={settings["execution.max_concurrent_tasks"]} min={1} max={16} set={set("execution.max_concurrent_tasks")} /> },
      { label: "Stop a job after", words: "timeout", ctl: one("Stop a job after", "execution.task_timeout_s", minutes([600, 1800, 3600, 7200, 14400])) },
      { label: "Try again if the AI has an error", words: "retry", ctl: <Size label="Try again if the AI has an error" value={settings["execution.max_retries"]} min={0} max={5} set={set("execution.max_retries")} unit="×" /> },
    ]],
    ["Local and API models", [
      { label: "Style", hint: "For models you connect yourself, here and below. Claude Code and Codex manage this on their own.", words: "temperature creative", ctl: one("Style", "agents.default_temperature", [[0.1, "Precise"], [0.2, "Normal"], [0.4, "Balanced"], [0.8, "Creative"]]) },
      { label: "Memory while working", hint: "More lets it keep more code in mind, and needs a bigger model.", words: "context", ctl: one("Memory while working", "agents.default_context_budget", [[8000, "Small"], [16000, "Medium"], [32000, "Large"], [64000, "Huge"]]) },
      { label: "Requests at once", hint: "For each connection. The rest wait their turn.", words: "inference", ctl: <Size label="Requests at once" value={settings["execution.max_concurrent_inference"]} min={1} max={8} set={set("execution.max_concurrent_inference")} /> },
      { label: "Stop a command after", words: "timeout", ctl: one("Stop a command after", "execution.command_timeout_s", minutes([30, 60, 120, 300, 600, 1800])) },
      { label: "Keep local models ready", hint: "Shorter frees up memory sooner.", words: "ollama", ctl: one("Keep local models ready", "models.keep_alive", [["1m", "1 minute"], ["5m", "5 minutes"], ["10m", "10 minutes"], ["30m", "30 minutes"], ["1h", "1 hour"], ["-1", "Always"]]) },
      { label: "Ollama address", ctl: <Typed mono label="Ollama address" value={settings["models.ollama_url"]} set={(v) => { if (/^https?:\/\/\S+$/.test(v)) set("models.ollama_url")(v); else toast("That needs to start with http://", "bad"); }} /> },
      { label: "Where local models are kept", words: "folder ollama", tall: true, ctl: <ModelFolder variant="row" /> },
    ]],
    ["Tools", [
      { label: "Web search", hint: "Lets models you connect yourself search the web. Claude Code already can.", words: "tavily", tall: true, ctl: <WebSearch /> },
      { label: "Connected apps", hint: "MCP servers, for models you connect yourself.", words: "mcp integrations", tall: true, ctl: <McpIntegrations servers={settings["integrations.mcp_servers"] || []} status={mcp?.servers || []} saving={busyMcp} onSave={async (next: any[]) => { setBusyMcp(true); try { await saveSettings({ "integrations.mcp_servers": next }); await reload(); } finally { setBusyMcp(false); } }} /> },
      { label: "Skills", hint: "Type / and a skill's name at the start of a message to use it, with any AI.", tall: true, ctl: <SkillsPanel /> },
      { label: "Hooks", hint: "Your own commands that run before or after a model you connect yourself uses a tool.", tall: true, ctl: <HooksPanel /> },
    ]],
    ["Shortcuts", [
      ...(Object.keys(ACTIONS) as Action[]).map((a) => ({ label: ACTIONS[a].label, words: "keyboard keys shortcut", ctl: <>{own[a] && own[a] !== ACTIONS[a].keys && <button className="btn" onClick={() => { const { [a]: _gone, ...rest } = own; set("ide.shortcuts")(rest); }}>Undo</button>}
        <Keys action={a} value={p.keys[a]} taken={(k) => { const o = (Object.keys(ACTIONS) as Action[]).find((x) => x !== a && p.keys[x] === k); return o && ACTIONS[o].label; }} set={(k) => set("ide.shortcuts")({ ...own, [a]: k })} /></> })),
    ]],
    ["About", [
      { label: "Atlas IDE", hint: "Free and open source, under the GNU AGPL 3.0 or later. It comes with no warranty.", words: "version", ctl: <><span className="mute">{about?.version}</span><button className="btn" onClick={() => openExternal("https://github.com/ryuzrx/atlas-harness")}>Source code</button></> },
      { label: "Your data", hint: about?.data_dir, words: "folder storage", ctl: isNative() ? <button className="btn" onClick={() => void nativeCall("reveal", { path: about?.data_dir })}>Show</button> : null },
      { label: "History kept", hint: "Steps of old jobs beyond this are cleared.", words: "storage events", ctl: one("History kept", "storage.event_retention", [[5000, "5,000 steps"], [20000, "20,000 steps"], [100000, "100,000 steps"], [1000000, "1,000,000 steps"]]) },
      { label: "Your settings", hint: "The file leaves out connected apps, because those can hold passwords.", words: "export import reset backup", ctl: <><button className="btn" onClick={exportAll}>Export</button><button className="btn" onClick={() => importAll(settings, saveSettings, toast)}>Import</button>
        <button className="btn" onClick={() => { if (window.confirm("Put every setting back to how it came? Your AIs, projects and history stay.")) void run("reset", async () => { await api("/settings/reset", { body: {} }); await saveSettings({ "onboarding.completed": true, "legal.acknowledged": settings["legal.acknowledged"] }); }, "Settings reset"); }}>Reset</button></> },
      { label: "Fine print", words: "terms privacy trademarks legal", ctl: <><button className="btn" onClick={() => setDoc("terms")}>Terms</button><button className="btn" onClick={() => setDoc("privacy")}>Privacy</button><button className="btn" onClick={() => setDoc("trademarks")}>Trademarks</button></> },
    ]],
  ];
  const want = q.trim().toLowerCase();
  const shown = want ? all.map(([n, items]) => [n, items.filter((i) => (i.label || i.words) && `${n} ${i.label} ${i.hint || ""} ${i.words || ""}`.toLowerCase().includes(want))] as [string, Item[]]).filter(([, i]) => i.length) : all.filter(([n], i) => n === on || (i === 0 && !all.some(([x]) => x === on)));
  return <div className="prefs" role="region" aria-label="Settings">
    <nav aria-label="Settings"><div className="top"><input autoFocus placeholder="Search settings" aria-label="Search settings" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape" && q) { e.stopPropagation(); setQ(""); } }} /></div>
      {all.map(([n]) => <button key={n} className={cx("item edge", !want && shown[0]?.[0] === n && "on")} aria-current={!want && shown[0]?.[0] === n ? "page" : undefined} onClick={() => { setQ(""); setOn(n); }}>{n}</button>)}</nav>
    <div className="page" key={want ? "search" : on}><div>
      {shown.map(([n, items]) => <section key={n} aria-label={n}><h2>{n}</h2>
        {items.map((i, k) => <div key={i.label || k} className={cx("pref", i.tall && "tall")} style={i.tall && !i.label ? { border: 0, padding: 0 } : undefined}><div>{i.label && <b style={{ fontWeight: 500 }}>{i.label}</b>}{i.hint && <p className="selectable">{i.hint}</p>}</div>{i.ctl && <div className={i.tall ? undefined : "ctl"}>{i.ctl}</div>}</div>)}</section>)}
      {!shown.length && <div className="mute">Nothing matches.</div>}
    </div></div>
    <div style={{ position: "absolute", right: 10, top: 8 }}><Ib label="Close settings" onClick={close}><X size={16} strokeWidth={1.6} /></Ib></div>
    <LegalDoc doc={doc} onClose={() => setDoc(null)} />
  </div>;
}

function importAll(settings: Record<string, any>, save: (p: Record<string, any>) => Promise<void>, toast: (m: string, t?: any) => void) {
  const i = document.createElement("input");
  i.type = "file"; i.accept = "application/json";
  i.onchange = async () => {
    try {
      const f = i.files?.[0];
      if (!f) return;
      const skip = ["integrations.mcp_servers", "onboarding.completed", "legal.acknowledged"];
      const next = Object.fromEntries(Object.entries(JSON.parse(await f.text())).filter(([k]) => k in settings && !skip.includes(k)));
      if (!Object.keys(next).length) throw new Error("That file has no Atlas settings in it.");
      await save(next);
      toast("Settings imported", "ok");
    } catch (e: any) { toast(e instanceof SyntaxError ? "That isn't a settings file." : e.message, "bad"); }
  };
  i.click();
}
