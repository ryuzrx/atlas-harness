// Runs inside the previewed app. Lets the user pick an element and tells Atlas where it came from.
(() => {
  if (window.__atlasPoint || window.parent === window) return;
  window.__atlasPoint = true;
  let origin = null, on = false, last = null;
  const send = (m) => origin && window.parent.postMessage({ atlas: 1, ...m }, origin);
  const rect = (el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; };
  const name = (el) => el.id || el.getAttribute("aria-label") || (typeof el.className === "string" && el.className.trim().split(/\s+/)[0]) || el.tagName.toLowerCase();

  // Frameworks keep the source file on the element in development builds.
  function source(el) {
    for (let n = el; n; n = n.parentElement) {
      const vue = n.__vueParentComponent || n.__vue__;
      if (vue) { const f = vue.type?.__file || vue.$options?.__file; if (f) return { file: f }; }
      if (n.__svelte_meta?.loc) return { file: n.__svelte_meta.loc.file, line: n.__svelte_meta.loc.line };
      const at = n.getAttribute?.("data-source") || n.getAttribute?.("data-astro-source-file");
      if (at) return { file: at };
      const key = Object.keys(n).find((k) => k.startsWith("__reactFiber$"));
      let f = key && n[key];
      while (f) {
        if (f._debugSource) return { file: f._debugSource.fileName, line: f._debugSource.lineNumber };
        const m = /\((https?:\/\/[^)]+?\.(?:jsx|tsx|js|ts))[?:)]/.exec((f._debugStack?.stack || "").split("\n").filter((l) => !/node_modules|\.vite\/|react-dom/.test(l)).join("\n"));
        if (m) return { file: decodeURIComponent(new URL(m[1]).pathname) };
        f = f._debugOwner || f.return;
      }
    }
    return null;
  }
  function details(el) {
    const s = getComputedStyle(el), r = rect(el);
    return {
      name: name(el), tag: el.tagName.toLowerCase(), id: el.id || "",
      classes: typeof el.className === "string" ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 12) : [],
      text: (el.innerText || el.value || el.alt || "").trim().slice(0, 160), rect: r, source: source(el),
      html: el.cloneNode(false).outerHTML.slice(0, 400), path: location.pathname + location.search,
      styles: { Size: `${Math.round(r.w)} × ${Math.round(r.h)}`, Text: s.color, Fill: s.backgroundColor, Font: `${s.fontFamily.split(",")[0].replace(/["']/g, "")} ${s.fontWeight}`, "Text size": s.fontSize, Padding: s.padding, Corners: s.borderRadius },
    };
  }
  const swallow = (e) => { if (on) { e.preventDefault(); e.stopImmediatePropagation(); } };
  for (const t of ["mousedown", "mouseup", "pointerdown", "pointerup", "dblclick", "contextmenu"]) addEventListener(t, swallow, true);
  addEventListener("mousemove", (e) => {
    const el = on && document.elementFromPoint(e.clientX, e.clientY);
    if (el && el !== last) { last = el; send({ type: "hover", name: name(el), rect: rect(el) }); }
  }, true);
  addEventListener("click", (e) => {
    if (!on) return;
    swallow(e);
    const el = document.elementFromPoint(e.clientX, e.clientY);
    if (el) send({ type: "pick", element: details(el) });
  }, true);
  addEventListener("keydown", (e) => { if (on && e.key === "Escape") { swallow(e); send({ type: "cancel" }); } }, true);
  addEventListener("message", (e) => {
    if (e.source !== window.parent || !e.data || e.data.atlas !== 1) return;
    if (!origin) origin = e.origin;
    if (e.origin !== origin) return;
    if (e.data.type === "point") { on = !!e.data.on; last = null; document.documentElement.style.cursor = on ? "crosshair" : ""; }
    if (e.data.type === "hello") send({ type: "ready", title: document.title, path: location.pathname });
  });
  const fail = (m) => send({ type: "error", message: String(m).slice(0, 400) });
  addEventListener("error", (e) => fail(e.message));
  addEventListener("unhandledrejection", (e) => fail(e.reason?.message || e.reason));
})();
