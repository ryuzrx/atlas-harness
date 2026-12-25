import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { ide, View } from "./model";
import { Action, ACTIONS } from "./prefs";

export interface EditorState { active: { path: string; line: number } | null; dirty: string[]; problems: number; views: { id: string; title: string; icon: string | null }[] }
/** Atlas's side bar buttons that open one of the editor's own panels. */
export const CODE_VIEWS: Record<string, string> = { files: "workbench.view.explorer", search: "workbench.view.search", git: "workbench.view.scm", plugins: "workbench.view.extensions" };
export const isCode = (v: View) => v in CODE_VIEWS || v.startsWith("x:");
/** The editor already does these itself with the usual keys. */
const OWN: Action[] = ["open", "search", "side", "terminal", "save"];

export const VsCode = forwardRef<HTMLIFrameElement, { pid: string; shown: boolean; keys: Record<Action, string>; act: (a: Action | "new") => void; failed: (message: string) => void; up: boolean }>(function VsCode({ pid, shown, keys, act, failed, up }, out) {
  const frame = useRef<HTMLIFrameElement>(null), [url, setUrl] = useState("");
  useImperativeHandle(out, () => frame.current!, [url]);
  useEffect(() => { let on = true; ide<{ url: string }>(pid, "/editor/open", {}).then((r) => { if (on) setUrl(r.url); }, (e) => { if (on) failed(e.message); }); return () => { on = false; }; }, [pid]);
  const now = useRef(act); now.current = act;
  useEffect(() => {
    if (!url) return;
    const origin = new URL(url).origin;
    const map = Object.fromEntries((Object.keys(keys) as Action[]).filter((a) => !(OWN.includes(a) && keys[a] === ACTIONS[a].keys)).map((a) => [keys[a], a]));
    const give = () => frame.current?.contentWindow?.postMessage({ atlas: "keys", keys: { "mod+n": "new", ...map } }, origin);
    const hear = (e: MessageEvent) => {
      if (e.origin !== origin || e.source !== frame.current?.contentWindow) return;
      if (e.data?.atlas === "ready") give();
      if (e.data?.atlas === "key" && (e.data.action in ACTIONS || e.data.action === "new")) now.current(e.data.action);
    };
    window.addEventListener("message", hear); give();
    return () => window.removeEventListener("message", hear);
  }, [url, keys]);
  return <>{url && <iframe ref={frame} src={url} title="Editor" className={`ide-vs ${shown && up ? "" : "off"}`} allow="clipboard-read; clipboard-write; fullscreen" referrerPolicy="no-referrer" />}
    {shown && !up && <div className="ide-empty"><span className="live">Opening the editor</span></div>}</>;
});
