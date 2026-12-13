import { useEffect, useMemo, useState } from "react";
import { AppShell, Plus, SignIn, ToastProvider, invalidate, useApi, useAuth, useToast } from "@paulbayfield/ui";
import { api, canContribute, STATUSES, type Me, type Monitor, type Project, type PublicStatus as PublicData, type ServerInfo, type Status } from "./lib/api";
import { AppContext, matches, type AppContextValue, type Editing } from "./lib/app";
import { useRouter } from "./lib/router";
import { SettingsProvider, useSettings } from "./lib/settings";
import { StatusSidebar } from "./components/Sidebar";
import { useSearch } from "./components/search";
import { useSettingsPages, useShortcuts } from "./components/settings/pages";
import { Overview } from "./components/Overview";
import { MonitorPage } from "./components/MonitorPage";
import { IncidentsPage } from "./components/IncidentsPage";
import { NotificationsPage } from "./components/NotificationsPage";
import { MessageEditor } from "./components/MessageEditor";
import { PublicStatus } from "./components/PublicStatus";
import { PageEditor, StatusPagesPage } from "./components/StatusPagesPage";
import { PostPage, PostsPage } from "./components/PostsPage";
import { MaintenancePage } from "./components/MaintenancePage";
import { SidePanel } from "./components/SidePanel";
import { statusKey } from "./components/status";

export default function App() {
  return (
    <SettingsProvider>
      <ToastProvider>
        <Root />
      </ToastProvider>
    </SettingsProvider>
  );
}

function Root() {
  const router = useRouter();
  const { t } = useSettings();
  const { me, setMe, reload, signOut, signinError } = useAuth<Me>();
  const [signingIn, setSigningIn] = useState(false);
  // Signed out at /: the default status page when there is one, else the sign-in card.
  const [hasPublic, setHasPublic] = useState<boolean | undefined>(undefined);

  useEffect(() => {
    if (me !== null || hasPublic !== undefined) return;
    api<PublicData>("/public/status").then(
      () => setHasPublic(true),
      () => setHasPublic(false),
    );
  }, [me, hasPublic]);

  const r = router.route;
  if (r.name === "status") {
    return <PublicStatus slug={r.slug} action={me ? { label: t("openDashboard"), run: () => router.navigate({ name: "overview" }, {}) } : { label: t("signIn"), run: () => router.navigate({ name: "overview" }, {}) }} />;
  }
  if (me === undefined) return <div className="splash" />;
  if (me === null) {
    if (r.name === "overview" && !signinError && !signingIn) {
      if (hasPublic === undefined) return <div className="splash" />;
      if (hasPublic) return <PublicStatus action={{ label: t("signIn"), run: () => setSigningIn(true) }} />;
    }
    return <SignIn appName={t("appName")} tagline={t("signInTagline")} error={signinError} onSignedIn={reload} />;
  }
  return <Shell me={me} setMe={setMe} router={router} signOut={signOut} />;
}

function Shell({ me, setMe, router, signOut }: { me: Me; setMe: (me: Me) => void; router: ReturnType<typeof useRouter>; signOut: () => void }) {
  const { t } = useSettings();
  const toast = useToast();
  const [editing, setEditing] = useState<Editing | null>(null);
  const server = useApi<ServerInfo>("/app/server").data;
  const monitorsReq = useApi<Monitor[]>("/app/monitors", true);
  const projectsReq = useApi<Project[]>("/app/projects", true);

  const r = router.route;
  const project = router.query.project !== undefined && /^\d+$/.test(router.query.project) ? Number(router.query.project) : null;
  const status = STATUSES.find((s) => s === router.query.status) ?? null;
  const visible = useMemo(() => (monitorsReq.data ?? []).filter((m) => matches(m, project, status)), [monitorsReq.data, project, status]);

  // A tab left open: tell when something goes down or comes back.
  const [seen, setSeen] = useState<Map<number, Status> | null>(null);
  useEffect(() => {
    const list = monitorsReq.data;
    if (!list) return;
    if (seen) {
      for (const m of list) {
        const before = seen.get(m.id);
        if (before && before !== m.status && (m.status === "down" || before === "down")) {
          toast(`${m.name}: ${t(statusKey(m.status))}`, m.status === "down" ? "error" : "info");
        }
      }
    }
    setSeen(new Map(list.map((m) => [m.id, m.status])));
    const down = list.filter((m) => m.status === "down").length;
    document.title = down ? `(${down}) ${t("appName")}` : t("appName");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [monitorsReq.data]);

  const reload = () => {
    invalidate("/app/monitors");
    invalidate("/app/projects");
    monitorsReq.reload();
    projectsReq.reload();
  };
  const contributor = canContribute(me);
  const edit = (e: Editing | null) => {
    if (e && !contributor) return;
    setEditing(e);
  };

  const value: AppContextValue = {
    me,
    setMe,
    server,
    route: r,
    query: router.query,
    navigate: router.navigate,
    setQuery: router.setQuery,
    monitors: monitorsReq.data,
    projects: projectsReq.data,
    visible,
    project,
    status,
    reload,
    editing,
    edit,
  };

  const projectName = project === 0 ? t("noProject") : projectsReq.data?.find((p) => p.id === project)?.name;
  const title =
    r.name === "monitor"
      ? (monitorsReq.data?.find((m) => m.id === r.id)?.name ?? t("monitor"))
      : r.name === "incidents"
        ? t("incidents")
        : r.name === "notifications" || r.name === "webhook"
          ? t("notifications")
          : r.name === "pages" || r.name === "page"
            ? t("statusPages")
            : r.name === "posts" || r.name === "post"
              ? t("posts")
              : r.name === "maintenance"
                ? t("maintenanceTitle")
                : (projectName ?? (status ? t(statusKey(status)) : t("overview")));

  const open = r.name === "monitor" ? monitorsReq.data?.find((m) => m.id === r.id) : undefined;
  const shortcuts = useShortcuts({
    add: contributor && !editing ? () => edit({ kind: "monitor", projectId: project }) : undefined,
    edit: contributor && open ? () => edit({ kind: "monitor", monitor: open }) : undefined,
    check: open && open.type !== "heartbeat" ? () => (document.querySelector(".monitor-actions button") as HTMLButtonElement | null)?.click() : undefined,
    overview: () => router.navigate({ name: "overview" }),
  });
  const settingsPages = useSettingsPages(value, shortcuts);
  const search = useSearch(value);
  const webhooks = r.name === "notifications";

  return (
    <AppContext.Provider value={value}>
      <AppShell
        user={me}
        signOut={signOut}
        version={server?.version && server.version !== "dev" ? server.version : __APP_VERSION__}
        title={title}
        loading={monitorsReq.loading && !monitorsReq.data}
        actions={
          contributor && (
            <button
              className="text-button"
              title={webhooks ? t("addWebhook") : `${t("addMonitor")} (N)`}
              disabled={!!editing}
              onClick={() => edit(webhooks ? { kind: "webhook" } : { kind: "monitor", projectId: project })}
            >
              <Plus size={14} />
              <span className="hide-mobile">{webhooks ? t("addWebhook") : t("addMonitor")}</span>
            </button>
          )
        }
        sidebar={<StatusSidebar />}
        panel={<SidePanel />}
        panelFocus={!!editing}
        onPanelDismiss={() => setEditing(null)}
        search={search}
        settings={settingsPages}
        shortcuts={shortcuts}
        onEscape={() => {
          // On a monitor's page, Esc goes back to the overview (once nothing else is open).
          if (editing || r.name !== "monitor") return false;
          router.navigate({ name: "overview" });
          return true;
        }}
        location={r}
      >
        {r.name === "overview" && <Overview />}
        {r.name === "monitor" && <MonitorPage key={r.id} id={r.id} />}
        {r.name === "incidents" && <IncidentsPage />}
        {r.name === "notifications" && <NotificationsPage />}
        {r.name === "webhook" && <MessageEditor key={r.id} id={r.id} />}
        {r.name === "pages" && <StatusPagesPage />}
        {r.name === "posts" && <PostsPage />}
        {r.name === "post" && <PostPage key={r.id} id={r.id} />}
        {r.name === "maintenance" && <MaintenancePage />}
        {r.name === "page" && <PageEditor key={r.id} id={r.id} />}
      </AppShell>
    </AppContext.Provider>
  );
}
