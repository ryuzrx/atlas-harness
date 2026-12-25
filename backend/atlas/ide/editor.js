// Runs first in the editor's page. Passes Atlas's own shortcuts up to Atlas, and nothing else.
(() => {
  const atlas = __ATLAS__;
  let keys = {};
  if (window.parent === window) return;
  addEventListener("message", (e) => { if (e.origin === atlas && e.source === window.parent && e.data?.atlas === "keys") keys = e.data.keys || {}; });
  addEventListener("keydown", (e) => {
    const mod = e.metaKey || e.ctrlKey;
    const pressed = [mod && "mod", e.altKey && "alt", e.shiftKey && "shift", String(e.key).toLowerCase()].filter(Boolean).join("+");
    const action = Object.prototype.hasOwnProperty.call(keys, pressed) && keys[pressed];
    if (!action || (e.ctrlKey && !e.metaKey && e.target?.closest?.(".xterm") && /Mac/.test(navigator.platform))) return;
    e.preventDefault(); e.stopImmediatePropagation();
    window.parent.postMessage({ atlas: "key", action }, atlas);
  }, true);
  window.parent.postMessage({ atlas: "ready" }, atlas);
})();
