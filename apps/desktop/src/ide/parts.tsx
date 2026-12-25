import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowUp, BadgeCheck, Check, ChevronDown, Eye, FilePlus2, FlaskConical, GitCompare, Hammer, Pencil, Search, Square, SquareTerminal, Trash2, Undo2, Wrench } from "lucide-react";
import { Model, Provider } from "../api";
import { cx } from "../components/ui";
import { usePrefs } from "./prefs";
import { aiName, groupName, Move, Pick, savePick, usable } from "./model";

const ICONS: Record<string, React.ElementType> = {
  read: Eye, search: Search, edit: Pencil, create: FilePlus2, delete: Trash2, command: SquareTerminal, test: FlaskConical, build: Hammer,
  proof: BadgeCheck, undo: Undo2, race: GitCompare, tool: Wrench,
};
export const MoveIcon = ({ move, size = 14 }: { move: Pick2; size?: number }) => { const I = ICONS[move.kind] || Pencil; return <I size={size} strokeWidth={1.6} />; };
type Pick2 = { kind: string } & Partial<Move>;

export function Ib({ label, onClick, children, pressed, disabled, className }: { label: string; onClick?: (e: React.MouseEvent) => void; children: React.ReactNode; pressed?: boolean; disabled?: boolean; className?: string }) {
  return <button className={cx("ib no-drag", className)} title={label} aria-label={label} aria-pressed={pressed} disabled={disabled} onClick={onClick}>{children}</button>;
}

/** A square menu that stays on screen and closes on Escape or an outside click. */
export function Drop({ at, up, onClose, children, label }: { at: DOMRect | { left: number; top: number; bottom: number }; up?: boolean; onClose: () => void; children: React.ReactNode; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<React.CSSProperties>({ visibility: "hidden", left: 0, top: 0 });
  useLayoutEffect(() => {
    const r = ref.current!.getBoundingClientRect();
    const top = up ? at.top - r.height - 6 : at.bottom + 4;
    setPos({ left: Math.max(6, Math.min(at.left, innerWidth - r.width - 6)), top: Math.max(6, Math.min(top, innerHeight - r.height - 6)) });
    ref.current!.querySelector<HTMLElement>("button,input")?.focus();
  }, []);
  useEffect(() => {
    const out = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(); }
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      const all = [...ref.current!.querySelectorAll<HTMLElement>("button")], i = all.indexOf(document.activeElement as HTMLElement);
      e.preventDefault(); all[(i + (e.key === "ArrowDown" ? 1 : all.length - 1)) % all.length]?.focus();
    };
    const left = () => { if (document.activeElement?.tagName === "IFRAME") onClose(); };   // clicks inside the editor don't reach this page
    window.addEventListener("blur", left); window.addEventListener("mousedown", out, true); window.addEventListener("keydown", key, true);
    return () => { window.removeEventListener("blur", left); window.removeEventListener("mousedown", out, true); window.removeEventListener("keydown", key, true); };
  }, []);
  return createPortal(<div ref={ref} role="menu" aria-label={label} className="drop" style={pos}>{children}</div>, document.querySelector(".ide") || document.body);
}

export function AiPicker({ value, onChange, models, providers, remember = true, up = true }: { value: Pick | null; onChange: (p: Pick) => void; models: Model[]; providers: Provider[]; remember?: boolean; up?: boolean }) {
  const [at, setAt] = useState<DOMRect | null>(null);
  const list = usable(models, providers);
  const groups = [...new Set(list.map((m) => m.provider_id))];
  return <>
    <button type="button" className="pick" aria-haspopup="menu" aria-expanded={!!at} onClick={(e) => setAt(at ? null : e.currentTarget.getBoundingClientRect())}>
      <span className="cut">{aiName(value, providers, models)}</span><ChevronDown size={13} /></button>
    {at && <Drop at={at} up={up} onClose={() => setAt(null)} label="Pick an AI">
      {!list.length && <div style={{ padding: "8px 12px" }} className="mute">No AI is connected yet. Add one in Settings.</div>}
      {groups.map((g) => <React.Fragment key={g}>
        <div className="lab">{groupName(providers.find((p) => p.id === g))}</div>
        {list.filter((m) => m.provider_id === g).map((m) => {
          const p = { provider_id: g, model: m.name! }, on = value?.provider_id === g && value.model === m.name;
          return <button key={m.name} role="menuitemradio" aria-checked={on} className="item" onClick={() => { if (remember) savePick(p); onChange(p); setAt(null); }}>
            <span className="grow cut">{aiName(p, providers, models)}</span>{on && <Check size={14} />}</button>;
        })}
      </React.Fragment>)}
    </Drop>}
  </>;
}

export function Composer({ placeholder, onSend, onStop, busy, children, autoFocus, disabled, draft, onDraft, label }: {
  placeholder: string; onSend: (text: string) => void | Promise<unknown>; onStop?: () => void; busy?: boolean; children?: React.ReactNode; autoFocus?: boolean; disabled?: boolean;
  draft: string; onDraft: (t: string) => void; label: string;
}) {
  const { sendWith, spellcheck } = usePrefs();
  const send = () => { const t = draft.trim(); if (t && !disabled) void onSend(t); };
  return <form className="composer" onSubmit={(e) => { e.preventDefault(); send(); }}>
    <textarea aria-label={label} spellCheck={spellcheck} autoFocus={autoFocus} value={draft} placeholder={placeholder} onChange={(e) => onDraft(e.target.value)}
      onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && (sendWith === "enter" || e.metaKey || e.ctrlKey)) { e.preventDefault(); send(); } }} />
    <footer>{children}<span className="grow" />
      {busy && !draft.trim() ? <button type="button" className="send" aria-label="Stop" title="Stop" onClick={onStop}><Square size={11} fill="currentColor" /></button>
        : <button className="send" aria-label="Send" title="Send" disabled={!draft.trim() || disabled}><ArrowUp size={15} strokeWidth={2} /></button>}
    </footer>
  </form>;
}

/** Drag handle between two panes. `sign` is which way makes the pane bigger. */
export function Grip({ dir, size, set, sign, min, max }: { dir: "v" | "h"; size: number; set: (n: number) => void; sign: 1 | -1; min: number; max: number }) {
  const [live, setLive] = useState(false);
  const start = useRef([0, 0]);
  useEffect(() => { document.body.classList.toggle("ide-dragging", live); return () => document.body.classList.remove("ide-dragging"); }, [live]);   // so the editor doesn't take the mouse
  const clamp = (n: number) => Math.round(Math.min(max, Math.max(min, n)));
  return <div role="separator" aria-orientation={dir === "v" ? "vertical" : "horizontal"} aria-valuenow={size} aria-label="Resize" tabIndex={0} className={cx("ide-grip", dir, live && "live")}
    onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); start.current = [dir === "v" ? e.clientX : e.clientY, size]; setLive(true); }}
    onPointerMove={(e) => { if (live) set(clamp(start.current[1] + sign * ((dir === "v" ? e.clientX : e.clientY) - start.current[0]))); }}
    onPointerUp={() => setLive(false)} onPointerCancel={() => setLive(false)}
    onKeyDown={(e) => { const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]; if (d) { e.preventDefault(); set(clamp(size + d * sign * 16)); } }} />;
}

export function Empty({ title, children }: { title: string; children?: React.ReactNode }) {
  return <div className="ide-empty"><b>{title}</b>{children}</div>;
}
