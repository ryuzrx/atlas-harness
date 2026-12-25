import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "@fontsource/jetbrains-mono/latin-400.css";
import "@fontsource/jetbrains-mono/latin-500.css";
import "./ide.css";
import { AppWindow, BadgeCheck, Blocks, Bot, ChevronDown, ChevronRight, ChevronUp, CircleX, File, Files, GitBranch, GitCompare, GitCompareArrows, History, MousePointerClick, PanelBottom, PanelLeft, PanelRight, Search, Settings, X } from "lucide-react";
import type { EditorView } from "@codemirror/view";
import { api, hasTrafficLights, isIdeApp, nativeCall, Model, Project, Provider, useApi, useConnected } from "../api";
import { AtlasMark } from "../components/Logo";
import { cx, useAction, useToast } from "../components/ui";
import { matches, useStore } from "../store";
import { AgentPage } from "./Agent";
import { ChatPane } from "./ChatPane";
import { Code, Compare } from "./Code";
import { Buffer, compare, Hooks, makeState, review, smallest, typing, typingFor } from "./editor";
import { FilesSide, GitInfo, GitSide, SearchSide } from "./Files";
import { aiName, backupFor, base, CODERS, FileData, ide, Move, Pick, POINTED, Problem, Proof, Race, RunState, savedPick, savePick, Tab, Timeline, usable, View } from "./model";
import { Drop, Empty, Grip, Ib } from "./parts";
import { Action, usePrefs } from "./prefs";
import { IdeSettings } from "./Settings";
import { Picked, PickedPanel, PointView, RunSetup } from "./Point";
import { ProofSide, ProofView } from "./Proof";
import { RaceSideBar, RaceView } from "./Race";
import { Term } from "./Term";
import { CODE_VIEWS, EditorState as Ed, isCode, VsCode } from "./VsCode";
import { Past, Ruler, TimeSide } from "./Time";

const BAR: { id: View; label: string; icon: React.ElementType }[] = [
  { id: "agent", label: "New project", icon: Bot }, { id: "files", label: "Files", icon: Files }, { id: "search", label: "Search", icon: Search }, { id: "git", label: "Git", icon: GitBranch },
  { id: "proof", label: "Proof", icon: BadgeCheck }, { id: "time", label: "Time machine", icon: History }, { id: "point", label: "Point and fix", icon: MousePointerClick }, { id: "race", label: "AI race", icon: GitCompare },
];
type Panel = "problems" | "terminal" | "time";
const LANGS: Record<string, string> = { ts: "TypeScript", tsx: "TypeScript", js: "JavaScript", jsx: "JavaScript", py: "Python", rs: "Rust", go: "Go", swift: "Swift", css: "CSS", html: "HTML", json: "JSON", md: "Markdown", rb: "Ruby", java: "Java", c: "C", cpp: "C++", sh: "Shell", sql: "SQL", vue: "Vue", yml: "YAML", yaml: "YAML", toml: "TOML" };

function useSaved<T>(key: string, start: T): [T, (v: T) => void] {
  const [v, set] = useState<T>(() => { try { const s = localStorage.getItem("atlas_ide_" + key); return s === null ? start : JSON.parse(s); } catch { return start; } });
  return [v, (n) => { set(n); try { localStorage.setItem("atlas_ide_" + key, JSON.stringify(n)); } catch { /* storage full */ } }];
}

export function IDE() {
  const { route, go } = useStore();
  const { data: projects, error } = useApi<Project[]>("/projects", ["project"]);
  const project = projects?.find((p) => p.id === route.id);
  const [first, setFirst] = useState<{ pid: string; conv: string } | null>(null);
  useEffect(() => { document.body.classList.add("ide-open"); return () => document.body.classList.remove("ide-open"); }, []);
  useEffect(() => { if (route.id) localStorage.setItem("atlas_ide_last", route.id); }, [route.id]);
  const looked = useRef(!isIdeApp() || !!route.id);   // the app opens where you left off
  useEffect(() => {
    if (!projects || looked.current) return;
    looked.current = true;
    const last = localStorage.getItem("atlas_ide_last");
    if (projects.some((p) => p.id === last && p.exists)) go({ name: "ide", id: last! });
  }, [projects]);
  if (!projects && !error) return <div className="ide" />;
  return <Workbench key={project?.id || "none"} project={project} projects={projects || []} first={first?.pid === project?.id ? first?.conv : undefined}
    open={(id, conv) => { setFirst(conv ? { pid: id, conv } : null); go({ name: "ide", id }); }} leave={() => go({ name: "chat" })} />;
}

function Workbench({ project, projects, first, open, leave }: { project?: Project; projects: Project[]; first?: string; open: (id: string, conv?: string) => void; leave: () => void }) {
  const pid = project?.id || "", { settingsOpen, setSettingsOpen, saveSettings, go } = useStore(), prefs = usePrefs();
  const toast = useToast(), { run } = useAction(), connected = useConnected();
  const on = (path: string) => (project ? `/ide/${pid}${path}` : null);
  const { data: models = [] } = useApi<Model[]>("/models", ["provider", "model"]);
  const { data: providers = [] } = useApi<Provider[]>("/providers", ["provider"]);
  const { data: files = [] } = useApi<string[]>(on("/files"), ["move", "task"]);
  const { data: timeline } = useApi<Timeline>(on("/moves"), ["move", "task"]);
  const { data: running } = useApi<RunState>(on("/run"), ["run"]);
  const { data: proofs = [] } = useApi<Proof[]>(on("/proofs"), ["proof"]);
  const { data: races = [] } = useApi<Race[]>(on("/races"), ["race"]);
  const { data: git, reload: reloadGit } = useApi<GitInfo>(project ? `/projects/${pid}/git` : null, ["move"]);

  // VS Code's editor, when this build has it; the small built-in one otherwise
  const { data: has } = useApi<{ ready: boolean }>("/ide/editor/ready"), [broken, setBroken] = useState(false);
  const code = !!has?.ready && !broken && prefs.plugins && !!project;
  const { data: ed } = useApi<Ed | null>(code ? on("/editor") : null, ["editor"]);
  const frame = useRef<HTMLIFrameElement>(null), early = useRef<any>(null);
  const tell = (body: { open?: string; line?: number; preview?: boolean; run?: string }, focus = true) => {
    if (focus) frame.current?.focus();
    void ide<{ ok: boolean }>(pid, "/editor/tell", body).then((r) => { if (!r.ok) early.current = body; }, (e) => toast(e.message, "bad"));
  };
  useEffect(() => { if (ed && early.current) { const b = early.current; early.current = null; tell(b, false); } }, [!!ed]);   // asked before it was up

  const [view, setView] = useState<View>(project ? "files" : "agent");
  const [side, setSide] = useSaved("side", true), [right, setRight] = useSaved("right", true), [bottom, setBottom] = useSaved("bottom", true);
  const [sideW, setSideW] = useSaved("side_w", 232), [rightW, setRightW] = useSaved("right_w", 340), [bottomH, setBottomH] = useSaved("bottom_h", 176);
  const [panel, setPanel] = useSaved<Panel>("panel", "time");
  const prove = prefs.prove, setProve = (v: boolean) => void saveSettings({ "ide.prove": v }).catch((e) => toast(e.message, "bad"));
  const [termUp, setTermUp] = useState(false);
  const [tabs, setTabs] = useState<Tab[]>([]), [active, setActive] = useState<string | null>(null);
  const [moment, setMoment] = useState<number | null>(null);
  const [conv, setConvRaw] = useState<string | null>(() => first || localStorage.getItem(`atlas_ide_chat_${pid}`));
  const [draft, setDraft] = useState("");
  const [quick, setQuick] = useState(false), [picker, setPicker] = useState<DOMRect | null>(null);
  const [picked, setPicked] = useState<Picked | null>(null), [pointing, setPointing] = useState(false);
  const [cursor, setCursor] = useState<[number, number]>([1, 1]), [jump, setJump] = useState<{ line: number; n: number }>();
  const [problems, setProblems] = useState<Record<string, Problem[]>>({});
  const [, redraw] = useState(0), bump = () => redraw((n) => n + 1);
  const [pick, setPickRaw] = useState<Pick | null>(savedPick);
  const setPick = (p: Pick) => { savePick(p); setPickRaw(p); };
  const setConv = (id: string | null) => { setConvRaw(id); if (id) localStorage.setItem(`atlas_ide_chat_${pid}`, id); else localStorage.removeItem(`atlas_ide_chat_${pid}`); };

  useEffect(() => { if (first) { setConv(first); setRight(true); } }, [first]);
  useEffect(() => {   // choose a working AI: the saved one if it still exists, else the best coding agent
    if (!models.length || !providers.length) return;
    const ok = usable(models, providers);
    if (pick && ok.some((m) => m.provider_id === pick.provider_id && m.name === pick.model)) return;
    // "opus" from an earlier version becomes the Opus in the list now
    const next = ok.find((m) => m.provider_id === pick?.provider_id && m.name!.includes(pick.model)) || ok.find((m) => m.provider_id === pick?.provider_id) || ok[0];
    if (next) setPickRaw({ provider_id: next.provider_id, model: next.name! });
  }, [models, providers]);

  // ---- open files --------------------------------------------------------------
  const buffers = useRef(new Map<string, Buffer>()), views = useRef(new Map<string, EditorView>());
  const attach = useCallback((path: string, v: EditorView | null) => { v ? views.current.set(path, v) : views.current.delete(path); }, []);
  const text = (b: Buffer) => b.state.doc.toString();
  const dirty = (b?: Buffer) => !!b && (b.state.doc.length !== b.saved.length || text(b) !== b.saved);
  const apply = (b: Buffer, spec: any) => { const v = views.current.get(b.path); if (v) v.dispatch(spec); else b.state = b.state.update(spec).state; };
  const setReview = (b: Buffer, r: FileData["review"]) => {
    const next = r ? r.text.replace(/\r\n/g, "\n") : null;
    b.created = !!r?.created;
    if (next === b.base) return;
    b.base = next;
    apply(b, { effects: review.reconfigure(next === null ? [] : compare(next, true)) });
  };
  const save = async (path: string, force = false) => {
    const b = buffers.current.get(path);
    if (!b) return;
    const body = text(b);
    try {
      let version: string | null = b.version;
      if (force) version = await ide<FileData>(pid, `/file?path=${encodeURIComponent(path)}`).then((d) => d.version || null, () => null);
      const r = await ide<{ version: string; problems: Problem[]; review: FileData["review"] }>(pid, "/file", { path, content: b.eol === "\n" ? body : body.replace(/\n/g, b.eol), version }, "PUT");
      b.saved = body; b.version = r.version; b.stale = false;
      setReview(b, r.review); setProblems((p) => ({ ...p, [path]: r.problems }));
    } catch (e: any) { if (e.status === 409) b.stale = true; else toast(e.message, "bad"); }
    bump();
  };
  const live = useRef<any>(null);
  const timers = useRef(new Map<string, number>());
  const later = (b: Buffer) => {   // autosave: a second after you stop typing
    clearTimeout(timers.current.get(b.path));
    if (prefs.autosave) timers.current.set(b.path, window.setTimeout(() => { if (buffers.current.get(b.path) === b && dirty(b) && !b.stale) void live.current.save(b.path); }, 1000));
  };
  live.current = { save, bump, setReview, later };
  useEffect(() => { for (const b of buffers.current.values()) { apply(b, { effects: typing.reconfigure(typingFor(prefs, text(b))) }); later(b); } }, [prefs.tabSize, prefs.wrap, prefs.autosave]);
  useEffect(() => { for (const v of views.current.values()) v.requestMeasure(); }, [prefs.fontSize]);
  const hooks: Hooks = useMemo(() => ({
    change: (b) => { live.current.bump(); live.current.later(b); }, cursor: (l, c) => setCursor([l, c]),
    kept: (b, kept, done) => { b.base = done ? null : kept; void ide(pid, "/review", { path: b.path, action: "keep", ...(done ? {} : { base: b.eol === "\n" ? kept : kept.replace(/\n/g, b.eol) }) }).catch((e) => toast(e.message, "bad"));
      if (done) setTimeout(() => apply(b, { effects: review.reconfigure([]) })); },
    put: (b) => setTimeout(() => void live.current.save(b.path)),
  }), [pid]);
  const activeFile = useRef<string | null>(null);

  const load = async (path: string) => {
    const d = await ide<FileData>(pid, `/file?path=${encodeURIComponent(path)}`);
    setProblems((p) => ({ ...p, [path]: d.problems }));
    if (d.content === undefined) { toast(d.unreadable || "That file can't be opened.", "bad"); return false; }
    const body = d.content.replace(/\r\n/g, "\n");
    const b: Buffer = { path, saved: body, version: d.version!, eol: d.eol || "\n", base: d.review ? d.review.text.replace(/\r\n/g, "\n") : null, created: !!d.review?.created, scroll: 0, state: null as any };
    b.state = makeState(body, b.base, prefs, () => (buffers.current.get(b.path) === b ? { b, h: hooks } : null));
    buffers.current.set(path, b);
    return true;
  };
  const show = (t: Tab, replace?: (x: Tab) => boolean) => {
    setTabs((ts) => { if (ts.some((x) => x.id === t.id)) return ts.map((x) => (x.id === t.id ? t : x)); const i = replace ? ts.findIndex(replace) : -1; return i < 0 ? [...ts, t] : ts.map((x, j) => (j === i ? t : x)); });
    setActive(t.id);
  };
  const openFile = async (path: string, line?: number, quietly = false) => {
    setQuick(false);
    if (code) { if (!quietly && !isCode(view)) setView("files"); tell({ open: path, line }, !quietly); return; }
    if (!buffers.current.has(path) && !(await run("open", () => load(path)))) return;
    show({ id: "file:" + path, kind: "file", path });
    if (line) setJump({ line, n: Date.now() });
  };
  const close = (t: Tab) => {
    if (t.kind === "file") {
      const b = buffers.current.get(t.path);
      if (dirty(b) && !b!.stale && !window.confirm(`Close ${base(t.path)} without saving your changes?`)) return;
      buffers.current.delete(t.path);
    }
    if (t.kind === "app") { setPicked(null); setPointing(false); }
    const i = tabs.findIndex((x) => x.id === t.id), rest = tabs.filter((x) => x.id !== t.id);
    setTabs(rest);
    if (active === t.id) setActive(rest[Math.min(i, rest.length - 1)]?.id || null);
    if (t.kind === "past") setMoment(null);
  };
  const forget = (gone: (p: string) => boolean) => {
    for (const p of [...buffers.current.keys()]) if (gone(p)) buffers.current.delete(p);
    setTabs((ts) => { const rest = ts.filter((t) => !((t.kind === "file" || t.kind === "diff") && gone(t.path))); setActive((a) => (rest.some((t) => t.id === a) ? a : rest[rest.length - 1]?.id || null)); return rest; });
  };

  // Files changed by an AI, the terminal or an undo: bring open tabs up to date without losing typing.
  const last = timeline?.moves[timeline.moves.length - 1]?.id, waiting = timeline?.reviews.map((r) => r.path).join("\n");
  useEffect(() => {
    let live = true;
    for (const b of [...buffers.current.values()]) void ide<FileData>(pid, `/file?path=${encodeURIComponent(b.path)}`).then((d) => {
      if (!live || buffers.current.get(b.path) !== b || d.content === undefined) return;
      const body = d.content.replace(/\r\n/g, "\n");
      if (d.version !== b.version) {
        if (dirty(b) && text(b) !== body) b.stale = true;
        else { apply(b, { changes: smallest(text(b), body) }); b.saved = body; b.version = d.version!; b.stale = false; }
      }
      if (!b.stale) setReview(b, d.review);
      setProblems((p) => ({ ...p, [b.path]: d.problems }));
      bump();
    }).catch((e) => { if (live && e.status === 404) { if (dirty(b)) { b.stale = true; bump(); } else forget((p) => p === b.path); } });
    return () => { live = false; };
  }, [last, waiting]);

  // Open what the AI is working on when nothing else is open, and the proof once there is one.
  const seen = useRef<number | null>(null);
  useEffect(() => {
    const moves = timeline?.moves;
    if (!moves) return;
    const from = seen.current;
    seen.current = moves[moves.length - 1]?.id || 0;
    if (from === null) return;
    for (const m of moves) {
      if (m.id <= from || m.source !== "ai") continue;
      if (m.data.proof) openProof(m.data.proof, m.label);
      else if (!tabs.length) { const f = m.files.find((x) => x.status !== "D"); if (f && !/lock/.test(f.path) && !ed?.active) void openFile(f.path, undefined, true); }
    }
  }, [last]);

  const openProof = (id: string, title?: string) => show({ id: "proof:" + id, kind: "proof", proof: id, title: proofs.find((p) => p.id === id)?.title || title || "Proof" }, (t) => t.kind === "proof");
  const openMove = (m: Move) => { setMoment(m.id); if (code && isCode(view)) setView(m.data.proof ? "proof" : "time"); if (m.data.proof) openProof(m.data.proof, m.label); else show({ id: "past", kind: "past", move: m.id, title: m.files.length === 1 ? base(m.files[0].path) : m.label }); };
  const openApp = () => show({ id: "app", kind: "app" });
  const setTermOn = (p: Panel) => { setPanel(p); setBottom(true); };
  useEffect(() => { if (panel === "terminal" && bottom) setTermUp(true); }, [panel, bottom]);
  const say = (content: string) => run("say", async () => {   // send straight to the chat from Point or Proof
    if (!pick) throw new Error("Pick an AI first.");
    
    const config = { mode: "model", ...pick, project_id: pid, ide: true, prove, backup: backupFor(pick, models, providers, prefs.backup) || null };
    let id = conv;
    if (!id) { id = (await api<{ id: string }>("/conversations", { body: { config } })).id; setConv(id); }
    setRight(true); setPicked(null);
    await api(`/conversations/${id}/messages`, { body: { content, config } });
  });
  const choose = (v: View) => {
    if (code && isCode(v)) {
      const run = CODE_VIEWS[v] || `workbench.view.extension.${v.slice(2)}`;
      if (v === view && ed) tell({ run: "workbench.action.toggleSidebarVisibility" }); else { setView(v); tell({ run }); }
      return;
    }
    if (v === view && side && v !== "agent" && v !== "point") { setSide(false); return; }
    setView(v); if (v !== "agent" && v !== "point") setSide(true);
    if (v === "point") { openApp(); setPointing(true); }
    if (v === "time") { setPanel("time"); }
  };

  const tab = tabs.find((t) => t.id === active);
  activeFile.current = tab?.kind === "file" ? tab.path : null;
  const agentPage = view === "agent" || !project;
  const codeView = code && !agentPage && isCode(view);
  // The editor takes a lot of memory, so it only starts once its page is first looked at
  const [started, setStarted] = useState("");
  useEffect(() => { if (codeView) setStarted(pid); }, [codeView, pid]);
  const act = (a: Action | "new") => {
    if (a === "settings") return setSettingsOpen(!settingsOpen);
    if (settingsOpen || !project || agentPage) return;
    if (a === "chat") return setRight(!right);
    if (code) {
      const run = { open: "workbench.action.quickOpen", search: "workbench.action.findInFiles", side: "workbench.action.toggleSidebarVisibility", terminal: "workbench.action.terminal.toggleTerminal", save: "workbench.action.files.save", close: "workbench.action.closeActiveEditor", new: "workbench.action.files.newUntitledFile" }[a];
      if (codeView) return tell({ run });
      if (a === "side") return setSide(!side);
      if (a === "close") { if (tab) close(tab); return; }
      if (a === "save") return;
      setView(a === "search" ? "search" : "files"); return tell({ run });
    }
    if (a === "open") setQuick(true);
    if (a === "search") { setView("search"); setSide(true); }
    if (a === "side") setSide(!side);
    if (a === "terminal") { if (bottom && panel === "terminal") setBottom(false); else setTermOn("terminal"); }
    if (a === "save" && activeFile.current) void save(activeFile.current);
    if (a === "close" && tab) close(tab);
  };
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const k = prefs.keys;
      if (isTerminal(e) && e.ctrlKey && !e.metaKey && e.key !== "`" && !matches(e, k.terminal) && !matches(e, k.settings)) return;   // the terminal keeps its own Ctrl keys
      const a = (Object.keys(k) as Action[]).find((x) => matches(e, k[x])) || (e.ctrlKey && e.key === "`" ? "terminal" : undefined);
      if (!a || (a !== "settings" && (settingsOpen || !project))) return;
      e.preventDefault(); e.stopPropagation(); act(a);
    };
    window.addEventListener("keydown", h, true);
    return () => window.removeEventListener("keydown", h, true);
  });
  const unsaved = [...buffers.current.values()].some(dirty) || !!ed?.dirty?.length;
  useEffect(() => { void nativeCall("unsaved", { on: unsaved }); return () => { void nativeCall("unsaved", { on: false }); }; }, [unsaved]);   // so quitting can ask first
  useEffect(() => { const h = (e: BeforeUnloadEvent) => { if ([...buffers.current.values()].some(dirty)) e.preventDefault(); }; window.addEventListener("beforeunload", h); return () => window.removeEventListener("beforeunload", h); }, []);

  const changed = useMemo(() => new Map([...(git?.dirty || []).map((d) => [d.path.split(" -> ").pop()!, d.code === "??" ? "N" : d.code.trim()[0]] as [string, string]), ...(timeline?.reviews || []).map((r) => [r.path, r.created ? "N" : "M"] as [string, string])]), [git, timeline]);
  const bad = Object.values(problems).flat(), shownPanel: Panel = code ? "time" : panel;
  const pending = timeline?.reviews.length || 0;
  const race = tab?.kind === "race" ? races.find((r) => r.id === tab.race) : undefined;
  const lastProof = proofs.find((p) => p.status !== "running");
  const ruler = timeline?.moves || [];
  const buf = tab?.kind === "file" ? buffers.current.get(tab.path) : undefined;

  const chips = project && !agentPage && <>
    {timeline?.busy && <span className="on">{aiName(pick, providers, models)} is working</span>}
    {running?.status === "running" && <button className="on" onClick={() => choose("point")}><AppWindow size={13} />Running</button>}
    {lastProof && lastProof.status !== "error" && <button className="on" onClick={() => { if (codeView) setView("proof"); openProof(lastProof.id); }}><BadgeCheck size={13} />{lastProof.status === "works" ? "Proved" : lastProof.status === "opens" ? "Opens" : "Broke"}</button>}</>;
  const bar = [...BAR.slice(0, 4), ...(code ? [{ id: "plugins" as View, label: "Plugins", icon: Blocks }] : []), ...BAR.slice(4)];
  return <div className={cx("ide", codeView && !settingsOpen && "coding")} role="application" aria-label="Atlas IDE" style={{ "--code": `${prefs.fontSize}px` } as React.CSSProperties}>
    <div className={cx("ide-title drag", hasTrafficLights() && "native")}>
      <div className="row" style={{ gap: 12 }}><button className="ib no-drag" title="Back to Atlas" aria-label="Back to Atlas" style={{ color: "#fff" }} onClick={leave}><AtlasMark size={17} /></button>
        {project && <button className="pick no-drag" aria-haspopup="menu" onClick={(e) => setPicker(e.currentTarget.getBoundingClientRect())}><b className="cut">{project.name}</b><ChevronDown size={13} /></button>}</div>
      {project ? <button className="ide-find no-drag" onClick={() => act("open")}><Search size={13} />Go to file</button> : <span />}
      <div className="row" style={{ justifyContent: "flex-end", gap: 2 }}>{project && !agentPage && <>{codeView && <span className="ide-status ide-chips no-drag">{chips}</span>}
        <Ib label="Side bar" pressed={codeView ? undefined : side} onClick={() => act("side")}><PanelLeft size={16} strokeWidth={1.5} /></Ib><Ib label="Bottom panel" pressed={bottom} onClick={() => setBottom(!bottom)}><PanelBottom size={16} strokeWidth={1.5} /></Ib><Ib label="Chat" pressed={right} onClick={() => setRight(!right)}><PanelRight size={16} strokeWidth={1.5} /></Ib></>}</div>
    </div>
    {picker && <Drop at={picker} onClose={() => setPicker(null)} label="Projects">{projects.filter((p) => p.exists).map((p) => <button key={p.id} className={cx("item", p.id === pid && "on")} onClick={() => { setPicker(null); open(p.id); }}><span className="cut">{p.name}</span></button>)}
      <button className="item" style={{ borderTop: "1px solid var(--border)" }} onClick={() => { setPicker(null); setView("agent"); }}>New project</button></Drop>}

    <div className="ide-body">
      <nav className="ide-bar" aria-label="Views">{bar.map((b) => <button key={b.id} title={b.label} aria-label={b.label} aria-current={!settingsOpen && (agentPage ? "agent" : view) === b.id ? "page" : undefined} disabled={!project && b.id !== "agent"} style={!project && b.id !== "agent" ? { opacity: 0.35 } : undefined} onClick={() => { if (settingsOpen) { setSettingsOpen(false); if (b.id === view) return; } choose(b.id); }}>
        <b.icon size={21} strokeWidth={1.5} />{b.id === "git" && !!git?.dirty?.length && <span className="count">{git.dirty.length > 99 ? "99" : git.dirty.length}</span>}</button>)}
        {code && ed?.views?.map((v) => <button key={v.id} title={v.title} aria-label={v.title} aria-current={!settingsOpen && !agentPage && view === `x:${v.id}` ? "page" : undefined} onClick={() => { if (settingsOpen) setSettingsOpen(false); choose(`x:${v.id}`); }}>
          {v.icon ? <i className="plug" style={{ maskImage: `url("${v.icon}")`, WebkitMaskImage: `url("${v.icon}")` }} /> : <Blocks size={21} strokeWidth={1.5} />}</button>)}<span className="grow" /><button title="Settings" aria-label="Settings" aria-current={settingsOpen ? "page" : undefined} onClick={() => setSettingsOpen(!settingsOpen)}><Settings size={21} strokeWidth={1.5} /></button></nav>
      {agentPage ? <AgentPage projects={projects} models={models} providers={providers} pick={pick} setPick={setPick} prove={prove} setProve={setProve} opened={(id) => { if (id === pid) setView("files"); else open(id); }} started={(id, c) => open(id, c)} /> : <>
        {side && !codeView && !(code && view === "point") && <><aside className="ide-side" style={{ width: sideW }} aria-label={BAR.find((b) => b.id === view)?.label}>
          {(view === "files" || view === "point") && <FilesSide pid={pid} name={project.name} files={files} current={tab && "path" in tab ? tab.path : undefined} changed={changed} open={(p) => void openFile(p)}
            renamed={(a, b) => { const was = [...buffers.current.keys()].filter((p) => p === a || p.startsWith(a + "/")); forget((p) => was.includes(p)); if (was.length === 1) void openFile(b + was[0].slice(a.length)); }} removed={(p) => forget((x) => x === p || x.startsWith(p + "/"))} />}
          {view === "search" && <SearchSide pid={pid} open={(p, l) => void openFile(p, l)} />}
          {view === "git" && <GitSide pid={pid} git={git} reload={reloadGit} diff={(p) => files.includes(p) ? show({ id: "diff:" + p, kind: "diff", path: p }) : show({ id: "diff:" + p, kind: "diff", path: p })} />}
          {view === "proof" && <ProofSide pid={pid} proofs={proofs} on={tab?.kind === "proof" ? tab.proof : undefined} open={(p) => openProof(p.id, p.title)} run={running} pick={pick} />}
          {view === "time" && <TimeSide timeline={timeline} on={moment} pick={openMove} />}
          {view === "race" && <RaceSideBar pid={pid} races={races} on={race?.id} open={(r) => show({ id: "race:" + r.id, kind: "race", race: r.id, title: r.prompt }, (t) => t.kind === "race")} pick={pick} models={models} providers={providers} />}
        </aside><Grip dir="v" size={sideW} set={setSideW} sign={1} min={180} max={480} /></>}

        <main className="ide-main">
          {code && started === pid && <VsCode ref={frame} pid={pid} shown={codeView} keys={prefs.keys} act={act} failed={(m) => { setBroken(true); toast(m, "bad"); }} up={!!ed} />}
          {!codeView && !!tabs.length && <div className="ide-tabs" role="tablist" aria-label="Open">{tabs.map((t) => {
            const b = t.kind === "file" ? buffers.current.get(t.path) : undefined, d = dirty(b);
            const I = t.kind === "file" ? File : t.kind === "diff" ? GitCompareArrows : t.kind === "past" ? History : t.kind === "proof" ? BadgeCheck : t.kind === "race" ? GitCompare : AppWindow;
            const name = t.kind === "file" || t.kind === "diff" ? base(t.path) : t.kind === "app" ? project.name : t.kind === "proof" ? proofs.find((p) => p.id === t.proof)?.title || t.title : t.title;
            return <div key={t.id} role="tab" aria-selected={t.id === active} tabIndex={t.id === active ? 0 : -1} className="ide-tab" title={"path" in t && t.path ? t.path : name} onMouseDown={(e) => { if (e.button === 1) { e.preventDefault(); close(t); } else if (e.button === 0) setActive(t.id); }}
              onKeyDown={(e) => { const i = tabs.indexOf(t), n = e.key === "ArrowRight" ? tabs[i + 1] : e.key === "ArrowLeft" ? tabs[i - 1] : undefined; if (n) { setActive(n.id); const row = e.currentTarget.parentElement!; requestAnimationFrame(() => row.querySelector<HTMLElement>('[aria-selected="true"]')?.focus()); } }}>
              <I size={14} strokeWidth={1.5} /><span className="cut">{name}</span><button className={cx("shut", d && "dirty")} aria-label={d ? `Close ${name}, not saved` : `Close ${name}`} onMouseDown={(e) => e.stopPropagation()} onClick={() => close(t)}><X size={13} /></button></div>;
          })}</div>}
          <div className="ide-stage" style={codeView ? { display: "none" } : undefined}>
            {tab?.kind === "file" && buf && <div className={cx("fill", buf.created && "whole")}>
              <div className="ide-crumbs">{tab.path.split("/").map((p, i, a) => <React.Fragment key={i}>{i > 0 && <ChevronRight size={12} />}<span className={i === a.length - 1 ? "" : "cut"} style={i === a.length - 1 ? { color: "#a5a5ac" } : undefined}>{p}</span></React.Fragment>)}</div>
              {buf.stale && <div className="ide-note"><span className="grow">This file changed while you were typing.</span><button className="btn" onClick={() => { buffers.current.delete(tab.path); void openFile(tab.path); }}>Use the new one</button><button className="btn w" onClick={() => void save(tab.path, true)}>Keep mine</button></div>}
              {buf.base !== null && !buf.stale && <div className="ide-note"><span className="grow">{buf.created ? "An AI made this file." : "An AI changed this file."}</span>
                <button className="btn w" onClick={() => void run("k", () => ide(pid, "/review", { path: tab.path, action: "keep" }))}>{buf.created ? "Keep" : "Keep all"}</button><button className="btn" disabled={timeline?.busy} title={timeline?.busy ? "Stop the AI first" : undefined} onClick={() => void run("k", () => ide(pid, "/review", { path: tab.path, action: "undo" }))}>{buf.created ? "Undo" : "Undo all"}</button></div>}
              <Code key={buf.path} buffer={buf} problems={problems[tab.path] || []} jump={jump} attach={attach} /></div>}
            {tab?.kind === "diff" && <div className="fill"><Committed pid={pid} path={tab.path} exists={files.includes(tab.path)} stamp={last} /></div>}
            {tab?.kind === "past" && <div className="fill"><Past pid={pid} move={ruler.find((m) => m.id === tab.move)} path={tab.path} setPath={(path) => show({ ...tab, path })} busyAi={!!timeline?.busy} /></div>}
            {tab?.kind === "proof" && <div className="fill"><ProofView pid={pid} id={tab.proof} waiting={pending > 0} keep={() => void run("k", () => ide(pid, "/review", { action: "keep" }), "Kept")} fix={(t) => void say(t)}
              seeCode={timeline?.reviews[0] ? () => void openFile(timeline.reviews[0].path) : undefined} /></div>}
            {tab?.kind === "race" && <div className="fill"><RaceView pid={pid} race={race} openProof={(id) => show({ id: "proof:" + id, kind: "proof", proof: id, title: "Proof" })} /></div>}
            {tabs.some((t) => t.kind === "app") && <div className="fill" style={{ display: tab?.kind === "app" ? "flex" : "none" }}><PointView pid={pid} run={running} pick={pick} setPick={setPick} models={models} providers={providers} picked={picked} setPicked={setPicked} pointing={pointing} setPointing={setPointing}
              refresh={last || 0} send={(t, about) => void say(t + POINTED + about)} /></div>}
            {!tab && <div className="fill">{!files.length ? <Empty title={timeline?.busy ? "Setting things up" : "This project is empty"}>{timeline?.busy ? "Files show up here as they're made." : "Ask for something in the chat, or make a file."}</Empty>
              : <Empty title={project.name}><RunSetupOrOpen pid={pid} run={running} open={openApp} /></Empty>}</div>}
          </div>
          {bottom && <><Grip dir="h" size={bottomH} set={setBottomH} sign={-1} min={110} max={Math.max(200, innerHeight - 260)} /><section className="ide-panel" style={{ height: bottomH }} aria-label="Bottom panel">
            <nav role="tablist" aria-label="Bottom panel">{([...(code ? [] : [["problems", bad.length ? `Problems ${bad.length}` : "Problems"], ["terminal", "Terminal"]]), ["time", "Time machine"]] as [Panel, string][]).map(([k, l]) => <button key={k} role="tab" aria-selected={shownPanel === k} onClick={() => setPanel(k)}>{l}</button>)}
              <span className="grow" />{pending > 0 && <span className="row" style={{ marginRight: 8 }}><span className="mute" style={{ marginRight: 10, fontSize: 12.5 }}>{pending === 1 ? "1 file to look at" : `${pending} files to look at`}</span><button className="btn" style={{ height: 24 }} onClick={() => void run("k", () => ide(pid, "/review", { action: "keep" }), "Kept")}>Keep all</button></span>}
              <Ib label={bottomH > 300 ? "Smaller" : "Bigger"} onClick={() => setBottomH(bottomH > 300 ? 176 : Math.round(innerHeight * 0.55))}><ChevronUp size={15} style={bottomH > 300 ? { transform: "rotate(180deg)" } : undefined} /></Ib><Ib label="Hide panel" onClick={() => setBottom(false)}><X size={15} /></Ib></nav>
            {shownPanel === "problems" && <div className="ide-scroll">{bad.map((p, i) => <button key={i} className="item" onClick={() => void openFile(p.path, p.line)}><CircleX size={14} /><span className="cut" style={{ color: "#fff" }}>{p.message}</span><span className="dim cut">{p.path}:{p.line}</span></button>)}{!bad.length && <div className="mute" style={{ padding: "4px 16px" }}>No problems in the files you have open.</div>}</div>}
            {shownPanel === "time" && <Ruler moves={ruler} on={moment} pick={openMove} />}
            {termUp && !code && <Term pid={pid} shown={panel === "terminal"} fontSize={prefs.termSize} />}
          </section></>}
        </main>
        {right && <><Grip dir="v" size={rightW} set={setRightW} sign={-1} min={280} max={620} /><aside className="ide-right" style={{ width: rightW }} aria-label="Chat">
          {picked && tab?.kind === "app" ? <PickedPanel picked={picked} open={(p, l) => void openFile(p, l)} close={() => setPicked(null)} /> :
            <ChatPane pid={pid} timeline={timeline} pick={pick} setPick={setPick} models={models} providers={providers} conv={conv} setConv={setConv} draft={draft} setDraft={setDraft} show={openMove} openProof={(id) => { if (code && isCode(view)) setView("proof"); openProof(id); }} openFile={(p) => void openFile(p)} close={() => setRight(false)} prove={prove} setProve={setProve} />}
        </aside></>}
      </>}
      {quick && project && <Quick files={files} close={() => setQuick(false)} open={(p) => void openFile(p)} />}
      {settingsOpen && <IdeSettings pick={pick} setPick={setPick} models={models} providers={providers} close={() => setSettingsOpen(false)} plugins={!!has?.ready} unsaved={code ? ed?.dirty.length || 0 : [...buffers.current.values()].filter(dirty).length} code={code ? (run) => { setSettingsOpen(false); setView(run === "workbench.view.extensions" ? "plugins" : "files"); tell({ run }); } : undefined} />}
    </div>

    <footer className="ide-status">
      {project && !agentPage && <>{git?.is_repo && <button onClick={() => { if (view !== "git") choose("git"); }}><GitBranch size={13} />{git.branch || "No commits yet"}</button>}
        {!code && <button onClick={() => setTermOn("problems")}><CircleX size={13} />{bad.length}</button>}<span className="grow" />
        {tab?.kind === "file" && <><span>Ln {cursor[0]}, Col {cursor[1]}</span><span>{LANGS[tab.path.split(".").pop() || ""] || "Text"}</span></>}
        {chips}</>}
      {!connected && <span className="on">Reconnecting</span>}
      {(agentPage || !project) && <><span className="grow" />{!usable(models, providers).some((m) => CODERS.includes(providers.find((p) => p.id === m.provider_id)?.kind || "")) && models.length > 0 && <button onClick={() => { localStorage.setItem("atlas_ide_settings", "Connected AIs"); setSettingsOpen(true); }}>Connect Claude Code or Codex for the best results</button>}</>}
    </footer>
  </div>;
}

const isTerminal = (e: KeyboardEvent) => !!(e.target as HTMLElement)?.closest?.(".xterm");

function RunSetupOrOpen({ pid, run, open }: { pid: string; run?: RunState; open: () => void }) {
  if (run?.status === "running") return <button className="btn w big" onClick={open}><AppWindow size={14} />Open your app</button>;
  if (run && (run.config.command || run.config.static)) return <RunSetup pid={pid} run={run} compact />;
  return <span>Pick a file, or ask for a change in the chat.</span>;
}

function Committed({ pid, path, exists, stamp }: { pid: string; path: string; exists: boolean; stamp?: number }) {
  const { data: old, reload } = useApi<{ content: string }>(`/ide/${pid}/committed?path=${encodeURIComponent(path)}`);
  const { data: now, reload: again } = useApi<FileData>(exists ? `/ide/${pid}/file?path=${encodeURIComponent(path)}` : null);
  useEffect(() => { void reload(); void again(); }, [stamp]);
  if (!old || (exists && !now)) return null;
  if (now?.unreadable) return <Empty title={base(path)}>{now.unreadable}</Empty>;
  return <><div className="ide-crumbs">{path} since the last commit</div><Compare path={path} before={old.content} after={exists ? now?.content || "" : ""} /></>;
}

function Quick({ files, open, close }: { files: string[]; open: (p: string) => void; close: () => void }) {
  const [q, setQ] = useState(""), [i, setI] = useState(0);
  const list = useMemo(() => {
    const want = q.toLowerCase().replace(/\s+/g, "");
    if (!want) return files.slice(0, 40);
    const score = (p: string) => { const n = base(p).toLowerCase(), f = p.toLowerCase(); if (n.startsWith(want)) return 0; if (n.includes(want)) return 1; if (f.includes(want)) return 2; let k = 0; for (const c of f) if (c === want[k]) k++; return k === want.length ? 3 : 9; };
    return files.map((p) => [score(p), p] as const).filter(([s]) => s < 9).sort((a, b) => a[0] - b[0] || a[1].length - b[1].length).slice(0, 40).map(([, p]) => p);
  }, [q, files]);
  useEffect(() => setI(0), [q]);
  return <div className="quick" role="dialog" aria-label="Go to file">
    <input autoFocus aria-label="File name" placeholder="Go to file" value={q} onChange={(e) => setQ(e.target.value)} onBlur={(e) => { if (!e.currentTarget.parentElement?.contains(e.relatedTarget as Node)) close(); }}
      onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); close(); } if (e.key === "Enter" && list[i]) open(list[i]); if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setI((n) => (n + (e.key === "ArrowDown" ? 1 : list.length - 1)) % Math.max(1, list.length)); } }} />
    <div className="list">{list.map((p, n) => <button key={p} className={cx("item", n === i && "on")} style={{ height: 28 }} ref={(el) => { if (n === i) el?.scrollIntoView({ block: "nearest" }); }} onClick={() => open(p)}><File size={14} strokeWidth={1.5} /><span>{base(p)}</span><span className="dim cut">{p.split("/").slice(0, -1).join("/")}</span></button>)}
      {!list.length && <div className="mute" style={{ padding: "6px 14px" }}>No file matches.</div>}</div>
  </div>;
}
