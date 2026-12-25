// Runs in the app's own page only, never inside the preview of someone's project.
(() => {
  const invoke = (kind, data) => window.__TAURI_INTERNALS__.invoke("native", { kind, data });
  const shell = { postMessage: ({ id, type, ...data }) => invoke(type, data).then((v) => id && window.__atlasNative?.(id, v), (e) => id && window.__atlasNative?.(id, { error: String(e) })) };
  Object.defineProperty(window, "__atlasShell", { value: Object.freeze(shell) });
  window.__atlasQuit = () => setTimeout(() => invoke("quit", { yes: window.confirm("Quit without saving? Some files have changes you haven't saved.") }));
  const drags = (t) => {
    for (; t && t !== document.body; t = t.parentElement) {
      if (t.classList?.contains("no-drag") || /^(BUTTON|INPUT|TEXTAREA|SELECT|A|KBD)$/.test(t.tagName)) return false;
      if (t.classList?.contains("drag")) return true;
    }
    return false;
  };
  document.addEventListener("mousedown", (e) => { if (e.button === 0 && e.detail === 1 && drags(e.target)) invoke("drag", {}); }, true);
  document.addEventListener("dblclick", (e) => { if (drags(e.target)) invoke("zoom", {}); }, true);
})();
