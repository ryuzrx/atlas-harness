import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
// prefs.ts only needs React and the store for its hook; the rest is plain functions.
register("data:text/javascript," + encodeURIComponent(`export async function resolve(s, c, n) { return s === "../store" ? { url: "data:text/javascript,export const useStore=()=>({})", shortCircuit: true } : n(s, c); }`), import.meta.url);
const { readPrefs, combo, showKeys, indentOf, ACTIONS } = await import("../src/ide/prefs.ts");

test("settings are read, and bad ones fall back", () => {
  const d = readPrefs(null);
  assert.deepEqual([d.fontSize, d.tabSize, d.wrap, d.autosave, d.prove, d.backup, d.sendWith, d.spellcheck], [13, 4, false, false, true, "auto", "enter", true]);
  const p = readPrefs({ "ide.font_size": 99, "ide.tab_size": "x", "ide.word_wrap": true, "ide.autosave": true, "ide.prove": false, "ide.backup": { provider_id: "p" }, "chat.send_key": "mod_enter", "chat.spellcheck": false, "ide.shortcuts": { side: "mod+alt+s", nope: "mod+x" } });
  assert.deepEqual([p.fontSize, p.tabSize, p.wrap, p.autosave, p.prove, p.backup, p.sendWith, p.spellcheck, p.keys.side, p.keys.open], [28, 4, true, true, false, "auto", "mod_enter", false, "mod+alt+s", "mod+p"]);
  assert.equal("nope" in p.keys, false);
  assert.deepEqual([d.plugins, readPrefs({ "ide.plugins": false }).plugins], [true, false]);
});
test("no two default shortcuts are the same", () => { const k = Object.values(ACTIONS).map((a) => a.keys); assert.equal(new Set(k).size, k.length); });
test("a shortcut needs a modifier", () => {
  const e = (key, o = {}) => ({ key, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...o });
  assert.equal(combo(e("a")), null);
  assert.equal(combo(e("Meta", { metaKey: true })), null);
  assert.equal(combo(e("F", { metaKey: true, shiftKey: true })), "mod+shift+f");
  assert.equal(combo(e("F5")), "f5");
  assert.equal(showKeys("mod+shift+f", true), "⌘⇧F");
  assert.equal(showKeys("mod+,", false), "Ctrl ,");
});
test("a file keeps its own indent", () => {
  assert.equal(indentOf("a\n  b\n    c\n  d\n"), "  ");
  assert.equal(indentOf("a\n    b\n        c\n"), "    ");
  assert.equal(indentOf("a\n\tb\n\tc\n"), "\t");
  assert.equal(indentOf("a\nb\n"), null);
});
