// What Settings changes in the IDE screens. The engine reads its own settings itself.
import { useMemo } from "react";
import { useStore } from "../store";

export const isMac = typeof navigator !== "undefined" && /Mac/.test(navigator.platform);

export interface Prefs {
  fontSize: number; tabSize: number; wrap: boolean; autosave: boolean; termSize: number;
  plugins: boolean; prove: boolean; backup: "auto" | "off" | { provider_id: string; model: string }; sendWith: "enter" | "mod_enter"; spellcheck: boolean;
  keys: Record<Action, string>;
}

export const ACTIONS = {
  open: { label: "Go to file", keys: "mod+p" }, search: { label: "Search in files", keys: "mod+shift+f" }, save: { label: "Save", keys: "mod+s" }, close: { label: "Close tab", keys: "mod+w" },
  side: { label: "Side bar", keys: "mod+b" }, terminal: { label: "Terminal", keys: "mod+j" }, chat: { label: "Chat", keys: "mod+l" }, settings: { label: "Settings", keys: "mod+," },
} as const;
export type Action = keyof typeof ACTIONS;

const within = (v: unknown, min: number, max: number, or: number) => { const n = Number(v); return v !== null && v !== "" && Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : or; };

export function readPrefs(s: Record<string, any> | null | undefined): Prefs {
  const own = s?.["ide.shortcuts"] || {}, b = s?.["ide.backup"];
  return {
    fontSize: within(s?.["ide.font_size"], 9, 28, 13), tabSize: within(s?.["ide.tab_size"], 1, 8, 4), wrap: !!s?.["ide.word_wrap"], autosave: !!s?.["ide.autosave"], termSize: within(s?.["ide.terminal_font_size"], 9, 28, 13),
    plugins: s?.["ide.plugins"] !== false, prove: s?.["ide.prove"] !== false, backup: b === "off" || (b && typeof b === "object" && b.provider_id && b.model) ? b : "auto",
    sendWith: s?.["chat.send_key"] === "mod_enter" ? "mod_enter" : "enter", spellcheck: s?.["chat.spellcheck"] !== false,
    keys: Object.fromEntries(Object.entries(ACTIONS).map(([k, a]) => [k, typeof own[k] === "string" && own[k] ? own[k] : a.keys])) as Record<Action, string>,
  };
}
export function usePrefs() { const { settings } = useStore(); return useMemo(() => readPrefs(settings), [settings]); }

/** The keys a person pressed, as "mod+shift+f". Null until a real key joins a modifier, so plain typing can't become a shortcut. */
export function combo(e: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">): string | null {
  if (["Meta", "Control", "Shift", "Alt", "Dead", "Unidentified"].includes(e.key)) return null;
  const mod = e.metaKey || e.ctrlKey;
  if (!mod && !/^F\d+$/.test(e.key)) return null;
  return [mod && "mod", e.altKey && "alt", e.shiftKey && "shift", e.key.toLowerCase()].filter(Boolean).join("+");
}
export function showKeys(keys: string, mac = isMac) {
  const names: Record<string, string> = mac ? { mod: "⌘", shift: "⇧", alt: "⌥" } : { mod: "Ctrl", shift: "Shift", alt: "Alt" };
  return keys.split("+").map((k) => names[k] || (k.length === 1 ? k.toUpperCase() : k[0].toUpperCase() + k.slice(1))).join(mac ? "" : " ");
}

/** How a file is already indented, so Tab matches it. Null when it doesn't show. */
export function indentOf(text: string): string | null {
  const seen: Record<string, number> = {};
  let last = 0;
  for (const line of text.split("\n", 600)) {
    if (line[0] === "\t") { seen["\t"] = (seen["\t"] || 0) + 1; continue; }
    if (!line.trim()) continue;
    const n = line.length - line.trimStart().length, step = Math.abs(n - last);
    if (n !== last && step > 1 && step <= 8) seen[step] = (seen[step] || 0) + 1;
    last = n;
  }
  const best = Object.entries(seen).sort((a, b) => b[1] - a[1])[0];
  return !best ? null : best[0] === "\t" ? "\t" : " ".repeat(Number(best[0]));
}
