import React, { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronRight, File, FilePlus2, Folder, FolderOpen } from "lucide-react";
import { api, useApi } from "../api";
import { cx, useAction } from "../components/ui";
import { base, ide } from "./model";
import { Drop, Ib } from "./parts";

interface Node { name: string; path: string; dir: boolean; kids: Node[] }
function grow(paths: string[]): Node[] {
  const root: Node = { name: "", path: "", dir: true, kids: [] };
  const dirs = new Map<string, Node>([["", root]]);
  const dir = (p: string): Node => {
    const had = dirs.get(p);
    if (had) return had;
    const cut = p.lastIndexOf("/"), n: Node = { name: p.slice(cut + 1), path: p, dir: true, kids: [] };
    dirs.set(p, n); dir(cut < 0 ? "" : p.slice(0, cut)).kids.push(n);
    return n;
  };
  for (const p of paths) { const cut = p.lastIndexOf("/"); dir(cut < 0 ? "" : p.slice(0, cut)).kids.push({ name: p.slice(cut + 1), path: p, dir: false, kids: [] }); }
  for (const d of dirs.values()) d.kids.sort((a, b) => +b.dir - +a.dir || a.name.localeCompare(b.name, undefined, { numeric: true }));
  return root.kids;
}

export function FilesSide({ pid, name, files, current, changed, open, renamed, removed }: {
  pid: string; name: string; files: string[]; current?: string; changed: Map<string, string>; open: (p: string) => void; renamed: (a: string, b: string) => void; removed: (p: string) => void;
}) {
  const key = `atlas_ide_open_${pid}`;
  const [shown, setShown] = useState<Set<string>>(() => { try { return new Set(JSON.parse(localStorage.getItem(key) || "[]")); } catch { return new Set(); } });
  const [menu, setMenu] = useState<{ node: Node; at: any } | null>(null);
  const [naming, setNaming] = useState<{ in: string; from?: string; value: string } | null>(null);
  const { run } = useAction();
  const tree = useMemo(() => grow(files), [files]);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { try { localStorage.setItem(key, JSON.stringify([...shown])); } catch { /* storage full */ } }, [shown]);
  useEffect(() => {
    if (!current) return;
    const parts = current.split("/").slice(0, -1);
    if (parts.length) setShown((s) => new Set([...s, ...parts.map((_, i) => parts.slice(0, i + 1).join("/"))]));
    requestAnimationFrame(() => box.current?.querySelector(".item.on")?.scrollIntoView({ block: "nearest" }));
  }, [current]);
  const flip = (p: string) => setShown((s) => { const n = new Set(s); n.has(p) ? n.delete(p) : n.add(p); return n; });
  const finish = async () => {
    const n = naming; setNaming(null);
    const value = n?.value.trim().replace(/^\/+/, "");
    if (!n || !value) return;
    const to = (n.in ? n.in + "/" : "") + value;
    if (n.from) { if (to !== n.from) { if (await run("f", () => ide(pid, "/rename", { path: n.from, to }))) renamed(n.from, to); } return; }
    if (await run("f", () => ide(pid, "/file", { path: to, content: "" }, "PUT"))) open(to);
  };
  const field = (depth: number) => <div className="row" style={{ height: 26, paddingLeft: 26 + depth * 16, paddingRight: 8 }}>
    <input autoFocus aria-label={naming?.from ? "New name" : "File name"} style={{ height: 24 }} value={naming!.value} onChange={(e) => setNaming({ ...naming!, value: e.target.value })} onBlur={finish}
      onFocus={(e) => { const dot = e.target.value.lastIndexOf("."); e.target.setSelectionRange(0, dot > 0 ? dot : e.target.value.length); }}
      onKeyDown={(e) => { if (e.key === "Enter") void finish(); if (e.key === "Escape") setNaming(null); }} /></div>;
  const rows = (nodes: Node[], depth: number): React.ReactNode => <>
    {naming && !naming.from && naming.in === (nodes === tree ? "" : undefined) && field(0)}
    {nodes.map((n) => {
      const isOpen = shown.has(n.path), badge = changed.get(n.path);
      if (naming?.from === n.path) return <React.Fragment key={n.path}>{field(depth)}</React.Fragment>;
      return <React.Fragment key={n.path + n.dir}>
        <button className={cx("item", n.path === current && "on")} style={{ paddingLeft: 12 + depth * 16 }} aria-expanded={n.dir ? isOpen : undefined} title={n.path}
          onClick={() => n.dir ? flip(n.path) : open(n.path)} onContextMenu={(e) => { e.preventDefault(); setMenu({ node: n, at: { left: e.clientX, top: e.clientY, bottom: e.clientY } }); }}>
          {n.dir ? isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} /> : <span style={{ width: 14 }} />}
          {n.dir ? isOpen ? <FolderOpen size={14} strokeWidth={1.5} /> : <Folder size={14} strokeWidth={1.5} /> : <File size={14} strokeWidth={1.5} />}
          <span className="cut grow">{n.name}</span>{badge && <span className="mono" style={{ fontSize: 11, color: "#fff" }}>{badge}</span>}
        </button>
        {n.dir && isOpen && <>{naming && !naming.from && naming.in === n.path && field(depth + 1)}{rows(n.kids, depth + 1)}</>}
      </React.Fragment>;
    })}
  </>;
  const act = (fn: () => void) => () => { setMenu(null); fn(); };
  return <>
    <header className="lab"><span className="grow">Files</span><Ib label="New file" onClick={() => setNaming({ in: "", value: "" })}><FilePlus2 size={15} strokeWidth={1.5} /></Ib></header>
    <div className="row cut" style={{ height: 24, padding: "0 12px 0 14px", fontWeight: 600 }}>{name}</div>
    <div className="ide-scroll" ref={box} role="tree" aria-label="Files">
      {naming && !tree.length && field(0)}
      {!!tree.length && rows(tree, 0)}
      {!tree.length && !naming && <div className="mute" style={{ padding: "8px 14px" }}>Nothing here yet.</div>}
    </div>
    {menu && <Drop at={menu.at} onClose={() => setMenu(null)} label={menu.node.name}>
      {menu.node.dir && <button className="item" onClick={act(() => { setShown((s) => new Set(s).add(menu.node.path)); setNaming({ in: menu.node.path, value: "" }); })}>New file in here</button>}
      <button className="item" onClick={act(() => setNaming({ in: menu.node.path.split("/").slice(0, -1).join("/"), from: menu.node.path, value: menu.node.name }))}>Rename</button>
      <button className="item" onClick={act(() => void navigator.clipboard?.writeText(menu.node.path))}>Copy path</button>
      <button className="item" onClick={act(async () => { if (await run("f", () => ide(pid, "/delete", { path: menu.node.path }), `Deleted ${menu.node.name}. Undo it in Time machine.`)) removed(menu.node.path); })}>Delete</button>
    </Drop>}
  </>;
}

interface Hit { line: number; text: string; at: number; len: number }
export function SearchSide({ pid, open }: { pid: string; open: (p: string, line: number) => void }) {
  const [q, setQ] = useState(""), [slow, setSlow] = useState("");
  const [exact, setExact] = useState(false), [regex, setRegex] = useState(false);
  useEffect(() => { const t = setTimeout(() => setSlow(q), 180); return () => clearTimeout(t); }, [q]);
  const { data, error, loading } = useApi<{ path: string; hits: Hit[] }[]>(slow ? `/ide/${pid}/search?q=${encodeURIComponent(slow)}&case=${exact}&regex=${regex}` : null, []);
  const n = data?.reduce((s, f) => s + f.hits.length, 0) || 0;
  return <>
    <header className="lab"><span className="grow">Search</span><Ib label="Match case" pressed={exact} onClick={() => setExact(!exact)}><b>Aa</b></Ib><Ib label="Use a pattern" pressed={regex} onClick={() => setRegex(!regex)}><b className="mono">.*</b></Ib></header>
    <div style={{ padding: "0 12px 8px" }}><input autoFocus aria-label="Search in files" placeholder="Search in files" value={q} onChange={(e) => setQ(e.target.value)} /></div>
    <div className="mute" style={{ padding: "0 14px 6px", minHeight: 24 }} role="status">{error || (slow && !loading && (n ? `${n} in ${data!.length} ${data!.length === 1 ? "file" : "files"}` : "Nothing found"))}</div>
    <div className="ide-scroll">{data?.map((f) => <div key={f.path} style={{ marginBottom: 6 }}>
      <div className="item" style={{ fontWeight: 600, color: "#fff" }} title={f.path}><File size={14} strokeWidth={1.5} /><span className="cut">{base(f.path)}</span><span className="dim cut">{f.path.split("/").slice(0, -1).join("/")}</span></div>
      {f.hits.map((h) => <button key={h.line} className="item mono" style={{ paddingLeft: 33, fontSize: 11.5 }} onClick={() => open(f.path, h.line)} title={h.text}>
        <span className="cut">{h.text.slice(0, h.at).trimStart().slice(-24)}<b style={{ color: "#000", background: "#fff" }}>{h.text.slice(h.at, h.at + h.len)}</b>{h.text.slice(h.at + h.len)}</span></button>)}
    </div>)}</div>
  </>;
}

export interface GitInfo { is_repo: boolean; branch?: string | null; dirty?: { code: string; path: string }[]; log?: { sha: string; subject: string; when: string }[] }
export function GitSide({ pid, git, reload, diff }: { pid: string; git?: GitInfo; reload: () => void; diff: (p: string) => void }) {
  const [message, setMessage] = useState("");
  const [off, setOff] = useState<Set<string>>(new Set());
  const { busy, run } = useAction();
  const files = (git?.dirty || []).map((d) => ({ code: d.code.trim(), path: d.path.split(" -> ").pop()!.replace(/^"|"$/g, "") }));
  const picked = files.filter((f) => !off.has(f.path));
  if (git && !git.is_repo) return <><header className="lab">Git</header><div className="mute" style={{ padding: "4px 14px" }}>This folder isn't using Git yet. Time machine still saves every change.
    <button className="btn" style={{ marginTop: 12 }} disabled={!!busy} onClick={() => run("i", () => api(`/projects/${pid}/git-init`, { body: {} })).then(reload)}>Start using Git</button></div></>;
  return <>
    <header className="lab">Git</header>
    <form style={{ padding: "0 12px 12px", display: "grid", gap: 8 }} onSubmit={async (e) => { e.preventDefault(); if (await run("c", () => ide(pid, "/commit", { message, paths: picked.map((f) => f.path) }), "Committed")) { setMessage(""); reload(); } }}>
      <input aria-label="Commit message" placeholder="What changed?" value={message} onChange={(e) => setMessage(e.target.value)} />
      <button className="btn w" disabled={!message.trim() || !picked.length || !!busy}>Commit {picked.length || ""}{git?.branch ? ` to ${git.branch}` : ""}</button>
    </form>
    <div className="ide-scroll">
      {!files.length && <div className="mute" style={{ padding: "0 14px" }}>Nothing to commit.</div>}
      {files.map((f) => <div key={f.path} className="item" style={{ paddingRight: 12 }}>
        <input type="checkbox" aria-label={`Include ${f.path}`} checked={!off.has(f.path)} onChange={() => setOff((s) => { const n = new Set(s); n.has(f.path) ? n.delete(f.path) : n.add(f.path); return n; })} />
        <button className="row grow" style={{ gap: 7, color: "inherit", height: 24 }} onClick={() => diff(f.path)} title={f.path}><span className="cut">{base(f.path)}</span><span className="dim cut grow" style={{ textAlign: "left" }}>{f.path.split("/").slice(0, -1).join("/")}</span></button>
        <span className="mono" style={{ fontSize: 11, color: "#fff" }}>{f.code === "??" ? "N" : f.code[0]}</span></div>)}
      {!!git?.log?.length && <div className="lab" style={{ padding: "20px 14px 6px" }}>Commits</div>}
      {git?.log?.map((c) => <div key={c.sha} style={{ padding: "5px 14px" }}><div className="cut" title={c.subject}>{c.subject}</div><div className="dim" style={{ fontSize: 12 }}>{c.when}</div></div>)}
    </div>
  </>;
}
