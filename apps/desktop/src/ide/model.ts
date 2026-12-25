// Shared shapes and small helpers for the IDE.
import { api, Model, Provider, TOKEN } from "../api";
import type { Prefs } from "./prefs";

export type View = "plugins" | `x:${string}` | "agent" | "files" | "search" | "git" | "proof" | "time" | "point" | "race";
export interface MoveFile { path: string; status: "A" | "M" | "D" | "T"; added: number; removed: number }
export interface Move {
  id: number; task_id?: string | null; source: "ai" | "you"; actor: string; kind: string; label: string;
  before_tree: string; after_tree: string; files: MoveFile[]; data: Record<string, any>; undone: number; at: number;
}
export interface Timeline { moves: Move[]; reviews: { path: string; created: boolean }[]; busy: boolean }
export interface Problem { path: string; line: number; col: number; message: string }
export interface FileData {
  path: string; size: number; content?: string; eol?: string; version?: string; unreadable?: string;
  review: { text: string; created: boolean } | null; problems: Problem[];
}
export interface ProofStep { label: string; result: string; ok: boolean; t: number; do?: string; rect?: number[] }
export interface Proof {
  id: string; task_id?: string; title: string; status: "running" | "works" | "opens" | "broke" | "error"; created_at: number;
  data: { kind?: "web" | "tests"; steps: ProofStep[]; errors?: string[]; frames?: number[]; seconds?: number; reason?: string; log?: string; plan?: any[] };
}
export interface RunState {
  status: "stopped" | "starting" | "running" | "failed"; error: string; command: string; url: string | null; log: string; browser: boolean;
  config: { command: string; static: string | null; test: string; detected: { command: string; static: string | null; test: string } };
}
export interface RaceSide {
  task_id: string; name: string; model: string; status: "running" | "proving" | "done" | "failed"; files?: MoveFile[]; summary?: string; seconds?: number;
  proof?: { id: string; status: Proof["status"]; reason: string };
}
export interface Race { id: string; prompt: string; status: "running" | "ready" | "kept" | "dropped"; created_at: number; data: { prove: boolean; kept?: string; sides: Record<"a" | "b", RaceSide> } }

export type Tab =
  | { id: string; kind: "file"; path: string }
  | { id: string; kind: "diff"; path: string }
  | { id: string; kind: "past"; move: number; path?: string; title: string }
  | { id: string; kind: "proof"; proof: string; title: string }
  | { id: string; kind: "race"; race: string; title: string }
  | { id: string; kind: "app" };

export const base = (p: string) => p.split("/").pop() || p;
export const clock = (at: number) => new Date(at * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
export const media = (proof: string, name: string) => `/api/ide/proofs/${proof}/${name}?token=${encodeURIComponent(TOKEN)}`;
export const VERDICT: Record<Proof["status"], string> = { works: "Works", opens: "Opens", broke: "Broke", error: "Not proved", running: "Trying it" };

/** What the user sees in a message, and the element it was about. */
export const POINTED = "\n\n[Pointed at] ";

// ---- which AI ------------------------------------------------------------------
export interface Pick { provider_id: string; model: string }
const PICK = "atlas_ide_ai";
export const CODERS = ["claude_code", "codex_cli"];
export const savedPick = (): Pick | null => { try { return JSON.parse(localStorage.getItem(PICK) || "null"); } catch { return null; } };
export const savePick = (p: Pick) => localStorage.setItem(PICK, JSON.stringify(p));
export function aiName(p: Pick | null, providers: Provider[], models: Model[]) {
  if (!p) return "Pick an AI";
  const kind = providers.find((x) => x.id === p.provider_id)?.kind;
  if (kind === "claude_code" && p.model === "default") return "Claude";
  if (kind === "claude_code" && !p.model.startsWith("claude-")) return `Claude ${p.model[0].toUpperCase()}${p.model.slice(1)}`;
  if (kind === "codex_cli" && p.model === "default") return "Codex";
  return models.find((m) => m.provider_id === p.provider_id && m.name === p.model)?.details?.display_name || p.model;
}
/** Models that can be used right now, coding agents first. */
export function usable(models: Model[], providers: Provider[]) {
  const live = new Map(providers.filter((p) => p.enabled && p.status !== "unavailable" && p.status !== "failed").map((p) => [p.id, p]));
  const rank = (m: Model) => { const i = CODERS.indexOf(live.get(m.provider_id)!.kind); return i < 0 ? 9 : i; };
  // Claude is picked by model, so Claude Code's own "default" isn't listed next to them
  const named = (m: Model) => !(m.name === "default" && live.get(m.provider_id)!.kind === "claude_code" && models.some((x) => x.provider_id === m.provider_id && x.name && x.name !== "default"));
  return models.filter((m) => m.name && !m.error && live.has(m.provider_id) && named(m)).sort((a, b) => rank(a) - rank(b));
}
/** What a group of models is called in the picker. */
export const groupName = (p?: Provider) => p?.kind === "claude_code" ? "Claude" : p?.kind === "codex_cli" ? "Codex" : p?.name;
/** Who takes over if the chosen AI stops: the one from Settings, else the first coding agent from a different provider. */
export function backupFor(p: Pick, models: Model[], providers: Provider[], choice: Prefs["backup"] = "auto"): Pick | undefined {
  if (choice === "off") return undefined;
  if (typeof choice === "object") return choice.provider_id === p.provider_id && choice.model === p.model ? undefined : choice;
  const m = usable(models, providers).find((x) => x.provider_id !== p.provider_id && CODERS.includes(providers.find((y) => y.id === x.provider_id)?.kind || ""));
  return m ? { provider_id: m.provider_id, model: m.name! } : undefined;
}

export const ide = <T = any>(pid: string, path: string, body?: any, method?: string) => api<T>(`/ide/${pid}${path}`, body === undefined ? {} : { body, method });
