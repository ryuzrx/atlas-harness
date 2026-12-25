import React, { Suspense, lazy, useEffect, useState } from "react";
import { WifiOff } from "lucide-react";
import { api, computerNativeCall, TOKEN, useApi, useConnected, isIdeApp } from "./api";
import { matches, useStore } from "./store";
import { Sidebar } from "./components/Sidebar";
import { Inspector } from "./components/Inspector";
import { CommandPalette, NewTaskModal } from "./components/Dialogs";
import { cx } from "./components/ui";
import { Chat } from "./views/Chat";
import { LEGAL_VERSION, Welcome } from "./components/Welcome";
import { Splash, ViewLoading } from "./components/LoadingScreen";
import { ModelDownloads } from "./components/ModelDownloads";

const Agents = lazy(() => import("./views/Agents").then((m) => ({ default: m.Agents })));
const WorkHome = lazy(() => import("./views/WorkHome").then((m) => ({ default: m.WorkHome })));
const Projects = lazy(() => import("./views/Projects").then((m) => ({ default: m.Projects })));
const Models = lazy(() => import("./views/Models").then((m) => ({ default: m.Models })));
const Activity = lazy(() => import("./views/Activity").then((m) => ({ default: m.Activity })));
const Settings = lazy(() => import("./views/Settings").then((m) => ({ default: m.Settings })));
const Automations = lazy(() => import("./views/Automations").then((m) => ({ default: m.Automations })));
const IDE = lazy(() => import("./ide/IDE").then((m) => ({ default: m.IDE })));
const Start = lazy(() => import("./ide/Start").then((m) => ({ default: m.Start })));
const Customizations = lazy(() => import("./views/Customizations").then((m) => ({ default: m.Customizations })));

function ComputerUseBridge() {
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      if (stopped) return;
      try {
        const request = await api<any>("/computer/next");
        if (request && !stopped) {
          const state = await api<{ active: boolean }>(`/computer/${encodeURIComponent(request.id)}/active`);
          if (state.active && !stopped) {
            const result = await computerNativeCall(request.id, request.action);
            if (!stopped) await api(`/computer/${encodeURIComponent(request.id)}/respond`, { body: { result } });
          }
        }
      } catch { /* a cancelled task or temporary reload will be retried by the next poll */ }
      if (!stopped) timer = setTimeout(poll, 400);
    };
    void poll();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, []);
  return null;
}

export function App() {
  const store = useStore();
  const { route, go, settings } = store;
  const connected = useConnected();
  const [splash, setSplash] = useState(() => !isIdeApp() && (!localStorage.getItem("atlas_welcome_seen") || localStorage.getItem("atlas_launch_animation") !== "0"));
  const { data: meta } = useApi<any>("/meta", ["settings"]);

  useEffect(() => {
    const sc = settings?.shortcuts || {};
    const h = (e: KeyboardEvent) => {
      if (route.name === "ide") return;   // the IDE has its own keys
      const typing = /INPUT|TEXTAREA|SELECT/.test((e.target as HTMLElement)?.tagName || "");
      if (matches(e, sc.palette)) { e.preventDefault(); store.setPaletteOpen(!store.paletteOpen); return; }
      if (matches(e, sc.new_task)) { e.preventDefault(); go({ name: "chat" }); return; }
      if (matches(e, sc.toggle_sidebar)) { e.preventDefault(); store.toggleSidebar(); return; }
      if (matches(e, sc.settings)) { e.preventDefault(); go({ name: "settings" }); return; }
      if (matches(e, sc.overview)) { e.preventDefault(); go({ name: "chat" }); return; }
      if (matches(e, sc.agents)) { e.preventDefault(); go({ name: "agents" }); return; }
      if (e.key === "Escape" && !typing && store.selection) store.select(null);
      if ((e.metaKey || e.ctrlKey) && e.key === "[") { e.preventDefault(); store.back(); }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [settings, store.paletteOpen, store.selection, route]);

  if (!TOKEN) {
    return <div className="h-full flex items-center justify-center text-ink-2 bg-bg">Open Atlas from the app to connect to its local backend.</div>;
  }
  const view = (() => {
    switch (route.name) {
      case "agents": return <Agents />;
      case "projects": return route.id ? <Projects /> : <WorkHome />;
      case "models": return <Models />;
      case "activity": return <Activity />;
      case "automations": return <Automations />;
      case "customizations": return <Customizations />;
      default: return null;
    }
  })();
  const isChat = route.name === "chat" || route.name === "overview";
  return (
    <div className="h-full flex overflow-hidden bg-[var(--base)]">
      <div className="contents" inert={splash}>
      {route.name !== "ide" && <Sidebar user={meta?.user} />}
      <main className="relative flex-1 min-w-0 h-full flex">
        {route.name === "ide" ? <Suspense fallback={<div className="fixed inset-0 z-30 bg-black" />}><IDE /></Suspense> : isChat ? <Chat /> : (
          <div className="relative flex-1 min-w-0 h-full flex flex-col">
            <header className="drag h-[68px] shrink-0 flex items-center px-10 pt-2" />
            <div className="flex-1 overflow-y-auto px-10 max-[760px]:px-6 pb-12 pt-6" key={route.name + (route.id || "")}>
              <div className={cx("fade-in", route.name === "projects" && !route.id && "h-full")}><Suspense fallback={<ViewLoading />}>{view}</Suspense></div>
            </div>
          </div>
        )}
        {!isChat && route.name !== "ide" && <Inspector />}
        {!connected && (
          <div role="status" className="absolute bottom-4 left-1/2 -translate-x-1/2 z-50 h-8 px-3 rounded-md bg-surface border border-line flex items-center gap-2 text-sm text-ink">
            <WifiOff size={13} className="text-bad" />Reconnecting to the local backend…</div>
        )}
        <ModelDownloads />
      <ComputerUseBridge />
      </main>
      {store.settingsOpen && route.name !== "ide" && <Suspense fallback={null}><Settings /></Suspense>}
      <NewTaskModal />
      <CommandPalette />
      {settings && (!settings["onboarding.completed"] || settings["legal.acknowledged"] !== LEGAL_VERSION) && (isIdeApp() ? <Suspense fallback={null}><Start /></Suspense> : <Welcome />)}
      </div>
      {splash && <Splash ready={Boolean(settings && meta)} onFinish={() => setSplash(false)} />}
    </div>
  );
}
