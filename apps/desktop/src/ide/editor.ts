// CodeMirror setup: monochrome highlighting, review of AI changes, and buffers that outlive their tab.
import { closeBrackets, closeBracketsKeymap, autocompletion, completionKeymap } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { bracketMatching, defaultHighlightStyle, foldKeymap, HighlightStyle, indentOnInput, indentUnit, LanguageDescription, syntaxHighlighting } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { setDiagnostics } from "@codemirror/lint";
import { getChunks, getOriginalDoc, unifiedMergeView } from "@codemirror/merge";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState, Extension, Transaction } from "@codemirror/state";
import { drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers, rectangularSelection } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import type { Problem } from "./model";
import { indentOf, Prefs } from "./prefs";

const mono = HighlightStyle.define([
  { tag: [t.keyword, t.modifier, t.operatorKeyword, t.definitionKeyword, t.controlKeyword, t.processingInstruction], color: "#8e8e94" },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.definition(t.function(t.variableName)), t.tagName, t.heading], color: "#fff", fontWeight: "500" },
  { tag: [t.typeName, t.className, t.namespace, t.literal, t.string, t.number, t.bool, t.null, t.atom, t.attributeValue, t.regexp, t.escape, t.url], color: "#b4b4bc" },
  { tag: [t.comment, t.meta, t.documentMeta], color: "#75757c" },
  { tag: t.strong, fontWeight: "700" }, { tag: t.emphasis, fontStyle: "italic" }, { tag: t.link, textDecoration: "underline" },
]);
void defaultHighlightStyle;

export const look: Extension = [syntaxHighlighting(mono), EditorView.theme({}, { dark: true })];

export async function languageFor(path: string): Promise<Extension> {
  const found = LanguageDescription.matchFilename(languages, path.split("/").pop() || path);
  try { return found ? await found.load() : []; } catch { return []; }
}

const button = (type: "accept" | "reject", action: (e: MouseEvent) => void) => {
  const b = document.createElement("button");
  b.className = `btn ${type === "accept" ? "w" : ""}`;
  b.textContent = type === "accept" ? "Keep" : "Undo";
  b.onmousedown = (e) => { e.preventDefault(); action(e); };
  b.onclick = (e) => { if (e.detail === 0) action(e as any); };   // keyboard
  return b;
};
export const compare = (original: string, controls: boolean): Extension =>
  unifiedMergeView({ original, mergeControls: controls ? button : false, highlightChanges: false, gutter: false, syntaxHighlightDeletions: true });

export interface Buffer { path: string; state: EditorState; saved: string; version: string; eol: string; base: string | null; created: boolean; scroll: number; stale?: boolean }
export interface Hooks { change: (b: Buffer) => void; cursor: (line: number, col: number) => void; kept: (b: Buffer, base: string, done: boolean) => void; put: (b: Buffer) => void }

export const lang = new Compartment(), review = new Compartment(), typing = new Compartment();
/** Tab size and word wrap. A file that already shows how it is indented keeps its own way. */
export const typingFor = (p: Prefs, doc: string): Extension => {
  const own = indentOf(doc);
  return [EditorState.tabSize.of(own && own !== "\t" ? own.length : p.tabSize), indentUnit.of(own || " ".repeat(p.tabSize)), p.wrap ? EditorView.lineWrapping : []];
};
const isReview = Transaction.userEvent;

export function makeState(doc: string, base: string | null, prefs: Prefs, hooks: () => { b: Buffer; h: Hooks } | null, readOnly = false): EditorState {
  return EditorState.create({
    doc,
    extensions: [
      lineNumbers(), highlightActiveLineGutter(), history(), drawSelection(), EditorState.allowMultipleSelections.of(true), indentOnInput(),
      bracketMatching(), closeBrackets(), autocompletion(), rectangularSelection(), highlightActiveLine(), highlightSelectionMatches(), search({ top: true }),
      EditorState.readOnly.of(readOnly), look, lang.of([]), review.of(base === null ? [] : compare(base, true)), typing.of(typingFor(prefs, doc)),
      keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap, ...completionKeymap, indentWithTab]),
      EditorView.updateListener.of((u) => {
        const now = hooks();
        if (!now) return;
        now.b.state = u.state;
        if (u.selectionSet || u.docChanged) {
          const head = u.state.selection.main.head, line = u.state.doc.lineAt(head);
          now.h.cursor(line.number, head - line.from + 1);
        }
        if (u.docChanged) now.h.change(now.b);
        for (const tr of u.transactions) {
          const what = tr.annotation(isReview);
          if (what === "accept") now.h.kept(now.b, getOriginalDoc(u.state).toString(), !getChunks(u.state)?.chunks.length);
          if (what === "revert") now.h.put(now.b);
        }
      }),
    ],
  });
}

/** Replace the text with as small an edit as possible so the cursor and scroll stay put. */
export function smallest(from: string, to: string) {
  let a = 0;
  while (a < from.length && a < to.length && from[a] === to[a]) a++;
  let x = from.length, y = to.length;
  while (x > a && y > a && from[x - 1] === to[y - 1]) { x--; y--; }
  return { from: a, to: x, insert: to.slice(a, y) };
}

export function mark(view: EditorView, problems: Problem[]) {
  const doc = view.state.doc;
  view.dispatch(setDiagnostics(view.state, problems.map((p) => {
    const line = doc.line(Math.min(Math.max(1, p.line), doc.lines));
    const from = Math.min(line.from + Math.max(0, p.col - 1), line.to);
    return { from: from === line.to ? line.from : from, to: line.to, severity: "error" as const, message: p.message };
  })));
}
