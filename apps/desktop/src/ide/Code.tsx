import React, { useEffect, useRef } from "react";
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView, lineNumbers } from "@codemirror/view";
import { Buffer, compare, lang, languageFor, look, mark } from "./editor";
import type { Problem } from "./model";

/** The live editor for one open file. The buffer owns the text, so switching tabs loses nothing. */
export function Code({ buffer, problems, jump, attach }: { buffer: Buffer; problems: Problem[]; jump?: { line: number; n: number }; attach: (path: string, view: EditorView | null) => void }) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  useEffect(() => {
    const v = view.current = new EditorView({ state: buffer.state, parent: host.current! });
    v.scrollDOM.scrollTop = buffer.scroll;
    attach(buffer.path, v);
    let on = true;
    void languageFor(buffer.path).then((l) => { if (on) v.dispatch({ effects: lang.reconfigure(l) }); });
    return () => { on = false; buffer.scroll = v.scrollDOM.scrollTop; buffer.state = v.state; attach(buffer.path, null); v.destroy(); };
  }, [buffer]);
  useEffect(() => { if (view.current) mark(view.current, problems); }, [problems, buffer]);
  useEffect(() => {
    const v = view.current;
    if (!v || !jump) return;
    const line = v.state.doc.line(Math.min(Math.max(1, jump.line), v.state.doc.lines));
    v.dispatch({ selection: EditorSelection.cursor(line.from), effects: EditorView.scrollIntoView(line.from, { y: "center" }) });
    v.focus();
  }, [jump, buffer]);
  return <div ref={host} style={{ flex: 1, minHeight: 0 }} />;
}

/** Read-only before/after of one file. */
export function Compare({ path, before, after }: { path: string; before: string; after: string }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const gone = !after && !!before;
    const v = new EditorView({ parent: host.current!, state: EditorState.create({ doc: gone ? before : after, extensions: [
      lineNumbers(), EditorState.readOnly.of(true), EditorView.editable.of(false), look, lang.of([]), !gone && before ? compare(before, false) : [],
    ] }) });
    if (!gone && before) {
      requestAnimationFrame(() => { v.dom.querySelector(".cm-changedLine, .cm-deletedChunk")?.scrollIntoView({ block: "center" }); v.scrollDOM.scrollLeft = 0; });
    }
    let on = true;
    void languageFor(path).then((l) => { if (on) v.dispatch({ effects: lang.reconfigure(l) }); });
    return () => { on = false; v.destroy(); };
  }, [path, before, after]);
  return <div ref={host} style={{ flex: 1, minHeight: 0 }} />;
}
