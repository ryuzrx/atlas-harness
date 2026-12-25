// Atlas inside the editor: shows what an AI changed, with Keep and Undo, and keeps Atlas told about saves and open files.
const vscode = require("vscode");
const fs = require("fs");
const path = require("path");
const { hunks } = require("./hunks");

/** Editor commands Atlas may ask for. */
const ALLOWED = new Set(["workbench.view.explorer", "workbench.view.search", "workbench.view.scm", "workbench.view.extensions", "workbench.action.toggleSidebarVisibility", "workbench.action.togglePanel",
  "workbench.action.terminal.toggleTerminal", "workbench.actions.view.problems", "workbench.action.quickOpen", "workbench.action.findInFiles", "workbench.action.files.save", "workbench.action.files.saveAll",
  "workbench.action.closeActiveEditor", "workbench.action.files.newUntitledFile", "workbench.action.openSettings", "workbench.action.focusActiveEditorGroup", "workbench.action.closeSidebar"]);

exports.activate = (context) => {
  // Plugins that wait for trust only start properly after a reload, so do that once, right after the person says yes.
  context.subscriptions.push(vscode.workspace.onDidGrantWorkspaceTrust(() => vscode.commands.executeCommand("workbench.action.reloadWindow")));
  const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  if (!root) return;
  const own = context.subscriptions, bases = new Map();   // path -> { text, created }
  const inside = (uri) => { if (uri.scheme !== "file") return null; const p = path.relative(root, uri.fsPath); return p && !p.startsWith("..") && !path.isAbsolute(p) ? p.split(path.sep).join("/") : null; };
  let ws, stopped = false, wait = 500, asked = 0;
  const waiting = new Map();
  const send = (m) => { if (ws?.readyState === 1) ws.send(JSON.stringify(m)); };
  const ask = (m) => new Promise((ok, no) => { const id = ++asked; waiting.set(id, { ok, no }); send({ ...m, id }); setTimeout(() => { if (waiting.delete(id)) no(new Error("Atlas didn't answer.")); }, 20000); });
  const fail = (e) => vscode.window.showErrorMessage(String(e?.message || e));

  // ---- what the AI changed -------------------------------------------------------
  const line = vscode.window.createTextEditorDecorationType({ isWholeLine: true, backgroundColor: "#ffffff12", borderColor: "#f5f5f6", borderStyle: "solid", borderWidth: "0 0 0 2px", overviewRulerColor: "#f5f5f6", overviewRulerLane: vscode.OverviewRulerLane.Left });
  const lenses = new vscode.EventEmitter(), texts = new vscode.EventEmitter();
  const changesIn = (doc) => { const p = inside(doc.uri), b = p && bases.get(p); return b ? hunks(b.text.split(/\r?\n/), doc.getText().split(/\r?\n/)) : []; };
  const paint = () => {
    for (const e of vscode.window.visibleTextEditors) e.setDecorations(line, inside(e.document.uri) && bases.has(inside(e.document.uri)) ? changesIn(e.document).filter((h) => h.newEnd > h.newStart).map((h) => new vscode.Range(h.newStart, 0, h.newEnd - 1, 0)) : []);
    const a = vscode.window.activeTextEditor, p = a && inside(a.document.uri);
    void vscode.commands.executeCommand("setContext", "atlas.changed", !!p && bases.has(p));
    lenses.fire();
  };
  let later;
  const repaint = () => { clearTimeout(later); later = setTimeout(paint, 150); };
  own.push(line, lenses, texts,
    vscode.workspace.registerTextDocumentContentProvider("atlas-before", { onDidChange: texts.event, provideTextDocumentContent: (uri) => bases.get(uri.path.slice(1))?.text ?? "" }),
    vscode.languages.registerCodeLensProvider({ scheme: "file" }, { onDidChangeCodeLenses: lenses.event, provideCodeLenses: (doc) => {
      const p = inside(doc.uri), b = p && bases.get(p);
      if (!b) return [];
      const top = new vscode.Range(0, 0, 0, 0), lens = (range, title, command, ...args) => new vscode.CodeLens(range, { title, command, arguments: args });
      const out = [lens(top, b.created ? "An AI made this file" : "An AI changed this file", b.created ? "" : "atlas.compare", doc.uri), lens(top, b.created ? "Keep" : "Keep all", "atlas.keepFile", doc.uri), lens(top, b.created ? "Undo" : "Undo all", "atlas.undoFile", doc.uri)];
      if (b.created) return out;
      out.push(lens(top, "Compare", "atlas.compare", doc.uri));
      const all = changesIn(doc);
      if (all.length > 1 && all.length <= 200) for (const h of all) {
        const at = Math.min(h.newStart, doc.lineCount - 1), r = new vscode.Range(at, 0, at, 0), added = h.newEnd - h.newStart, gone = h.oldEnd - h.oldStart;
        out.push(lens(r, added && gone ? `Changed ${added === 1 ? "this line" : `${added} lines`}` : added ? `Added ${added === 1 ? "this line" : `${added} lines`}` : `Removed ${gone === 1 ? "1 line" : `${gone} lines`} here`, ""), lens(r, "Keep", "atlas.keepOne", doc.uri, h), lens(r, "Undo", "atlas.undoOne", doc.uri, h));
      }
      return out;
    } }));

  const target = (uri) => uri || vscode.window.activeTextEditor?.document.uri;
  const settle = async (uri, action) => {
    uri = target(uri); const p = uri && inside(uri);
    if (!p || !bases.has(p)) return;
    const doc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
    if (doc?.isDirty && !(await doc.save())) return;
    await ask({ t: "review", path: p, action }).catch(fail);
  };
  const same = (doc, h) => changesIn(doc).some((x) => JSON.stringify(x) === JSON.stringify(h));   // the file may have moved on since the buttons were drawn
  own.push(
    vscode.commands.registerCommand("atlas.keepFile", (uri) => settle(uri, "keep")),
    vscode.commands.registerCommand("atlas.undoFile", (uri) => settle(uri, "undo")),
    vscode.commands.registerCommand("atlas.compare", (uri) => { uri = target(uri); const p = uri && inside(uri); if (p && bases.has(p)) return vscode.commands.executeCommand("vscode.diff", vscode.Uri.from({ scheme: "atlas-before", path: "/" + p }), uri, `${path.basename(p)}: before and after the AI`); }),
    vscode.commands.registerCommand("atlas.keepOne", async (uri, h) => {
      const doc = await vscode.workspace.openTextDocument(uri), p = inside(uri), b = p && bases.get(p);
      if (!b || !same(doc, h)) return;
      const eol = /\r\n/.test(b.text) ? "\r\n" : "\n", old = b.text.split(/\r?\n/), now = doc.getText().split(/\r?\n/);
      old.splice(h.oldStart, h.oldEnd - h.oldStart, ...now.slice(h.newStart, h.newEnd));
      await ask({ t: "review", path: p, action: "keep", base: old.join(eol) }).catch(fail);
    }),
    vscode.commands.registerCommand("atlas.undoOne", async (uri, h) => {
      const doc = await vscode.workspace.openTextDocument(uri), p = inside(uri), b = p && bases.get(p);
      if (!b || !same(doc, h)) return;
      const back = b.text.split(/\r?\n/).slice(h.oldStart, h.oldEnd), eol = doc.eol === vscode.EndOfLine.CRLF ? "\r\n" : "\n", edit = new vscode.WorkspaceEdit();
      const end = h.newEnd < doc.lineCount;   // whole lines, and the last one has no line break after it
      const range = end ? new vscode.Range(h.newStart, 0, h.newEnd, 0) : new vscode.Range(h.newStart ? doc.lineAt(h.newStart - 1).range.end : new vscode.Position(0, 0), doc.lineAt(doc.lineCount - 1).range.end);
      edit.replace(uri, range, end ? back.map((l) => l + eol).join("") : (h.newStart && back.length ? eol : "") + back.join(eol));
      if (await vscode.workspace.applyEdit(edit)) await doc.save();
    }));

  // ---- telling Atlas what is open --------------------------------------------------
  const views = () => vscode.extensions.all.filter((x) => !x.packageJSON.isBuiltin && !x.id.startsWith("vscode.")).flatMap((x) => (x.packageJSON.contributes?.viewsContainers?.activitybar || []).map((c) => {
    let icon = null;
    try { const f = path.resolve(x.extensionPath, String(c.icon)); if (/\.(svg|png)$/i.test(f) && f.startsWith(x.extensionPath + path.sep) && fs.statSync(f).size < 60000) icon = `data:image/${/svg$/i.test(f) ? "svg+xml" : "png"};base64,${fs.readFileSync(f).toString("base64")}`; } catch { /* no picture */ }
    return { id: String(c.id), title: String(c.title || x.packageJSON.displayName || x.id).replace(/^%.*%$/, x.packageJSON.displayName || x.id).slice(0, 60), icon };
  })).filter((v) => /^[\w.-]+$/.test(v.id)).slice(0, 20);
  let told = "", telling;
  const tell = () => { clearTimeout(telling); telling = setTimeout(() => {
    const a = vscode.window.activeTextEditor, p = a && inside(a.document.uri);
    const m = { t: "state", active: p ? { path: p, line: a.selection.active.line + 1 } : null, dirty: vscode.workspace.textDocuments.filter((d) => d.isDirty && d.uri.scheme === "file").map((d) => inside(d.uri) || d.uri.fsPath),
      problems: vscode.languages.getDiagnostics().reduce((n, [, d]) => n + d.filter((x) => x.severity === vscode.DiagnosticSeverity.Error).length, 0), views: views() };
    const s = JSON.stringify(m);
    if (s !== told) { told = s; send(m); }
  }, 200); };
  const wrote = (uris, what) => { const paths = uris.map(inside).filter(Boolean); if (paths.length) send({ t: "wrote", paths, what }); };
  own.push(vscode.window.onDidChangeActiveTextEditor(() => { paint(); tell(); }), vscode.window.onDidChangeVisibleTextEditors(paint), vscode.window.onDidChangeTextEditorSelection(tell),
    vscode.workspace.onDidChangeTextDocument((e) => { const p = inside(e.document.uri); if (p && bases.has(p)) repaint(); tell(); }), vscode.workspace.onDidCloseTextDocument(tell), vscode.languages.onDidChangeDiagnostics(tell), vscode.extensions.onDidChange(tell),
    vscode.workspace.onDidSaveTextDocument((d) => { wrote([d.uri], "save"); tell(); }), vscode.workspace.onDidCreateFiles((e) => wrote([...e.files], "create")), vscode.workspace.onDidDeleteFiles((e) => wrote([...e.files], "delete")), vscode.workspace.onDidRenameFiles((e) => wrote(e.files.map((f) => f.newUri), "rename")));

  // ---- the line to Atlas -------------------------------------------------------------
  const hear = async (m) => {
    if (m.id && waiting.has(m.id)) { const w = waiting.get(m.id); waiting.delete(m.id); return m.error ? w.no(new Error(m.error)) : w.ok(m); }
    if (m.t === "reviews") {
      bases.clear();
      for (const r of m.items) bases.set(r.path, { text: r.text, created: r.created });
      for (const d of vscode.workspace.textDocuments) if (d.uri.scheme === "atlas-before") texts.fire(d.uri);
      return paint();
    }
    if (m.t === "run" && (ALLOWED.has(m.command) || /^workbench\.view\.extension\.[\w.-]+$/.test(m.command))) return vscode.commands.executeCommand(m.command, ...(m.args || []));
    if (m.t === "prefs") { const c = vscode.workspace.getConfiguration(); for (const [k, v] of Object.entries(m.values)) if (JSON.stringify(c.get(k)) !== JSON.stringify(v)) await c.update(k, v, vscode.ConfigurationTarget.Global); return; }
    if (m.t === "open") {
      const uri = vscode.Uri.file(path.join(root, m.path));
      if (!inside(uri)) return;
      if (!m.line && !/\.(tsx?|jsx?|py|rs|go|css|html|json|md|txt|swift|sh|rb|java|c|h|cpp)$/i.test(m.path)) return vscode.commands.executeCommand("vscode.open", uri);
      const at = new vscode.Position(Math.max(0, (m.line || 1) - 1), 0);
      await vscode.window.showTextDocument(uri, { preview: !!m.preview, ...(m.line ? { selection: new vscode.Range(at, at) } : {}) });
    }
  };
  const connect = () => {
    if (stopped) return;
    let link;
    try { link = JSON.parse(fs.readFileSync(path.join(context.globalStorageUri.fsPath, "link.json"), "utf8")); } catch { return; }
    ws = new WebSocket(link.url);
    ws.onopen = () => { wait = 500; told = ""; send({ t: "hello", key: link.key, folder: root }); tell(); };
    ws.onmessage = (e) => { let m; try { m = JSON.parse(e.data); } catch { return; } Promise.resolve(hear(m)).catch(fail); };
    ws.onclose = () => { if (!stopped) { setTimeout(connect, wait); wait = Math.min(wait * 2, 10000); } };
    ws.onerror = () => {};
  };
  connect();
  own.push({ dispose: () => { stopped = true; ws?.close(); } });
};
