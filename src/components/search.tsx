// Status's results in the search palette (Ctrl+K): monitors, projects, pages and actions. The shell
// adds the settings pages.

import { useCallback, type CSSProperties } from "react";
import { AlertTriangle, Bell, Globe, Home, Megaphone, Plus, Wrench, type SearchResult, type SearchSource } from "@paulbayfield/ui";
import { canContribute } from "../lib/api";
import type { AppContextValue } from "../lib/app";
import { useSettings } from "../lib/settings";
import type { StringKey } from "../lib/i18n";
import { StatusDot } from "./status";

export function useSearch({ me, monitors, projects, navigate, edit }: AppContextValue): SearchSource {
  const { t } = useSettings();
  return useCallback(
    (q, keep) => {
      const out: SearchResult[] = [];
      for (const m of (monitors ?? []).filter((m) => keep(m.name) || (!!q && keep(m.target))).slice(0, q ? 20 : 8)) {
        out.push({
          key: `m:${m.id}`,
          section: t("monitors"),
          title: m.name,
          extra: m.type === "heartbeat" ? t("type_heartbeat") : m.target.replace(/^https?:\/\//, ""),
          icon: <StatusDot status={m.status} />,
          run: () => navigate({ name: "monitor", id: m.id }),
        });
      }
      if (q) {
        for (const p of (projects ?? []).filter((p) => keep(p.name))) {
          out.push({
            key: `p:${p.id}`,
            section: t("projects"),
            title: p.name,
            icon: <span className="project-dot" style={{ "--c": p.color } as CSSProperties} />,
            run: () => navigate({ name: "overview" }, { project: String(p.id) }),
          });
        }
        const pages: [StringKey, React.ReactNode, () => void][] = [
          ["overview", <Home size={16} />, () => navigate({ name: "overview" }, {})],
          ["incidents", <AlertTriangle size={16} />, () => navigate({ name: "incidents" }, {})],
          ["notifications", <Bell size={16} />, () => navigate({ name: "notifications" }, {})],
          ["posts", <Megaphone size={16} />, () => navigate({ name: "posts" }, {})],
          ["maintenanceTitle", <Wrench size={16} />, () => navigate({ name: "maintenance" }, {})],
          ["statusPages", <Globe size={16} />, () => navigate({ name: "pages" }, {})],
        ];
        for (const [label, icon, run] of pages) if (keep(t(label))) out.push({ key: `page:${label}`, section: t("pages"), title: t(label), icon, run });
      }
      if (canContribute(me)) {
        const actions: [StringKey, () => void][] = [
          ["addMonitor", () => edit({ kind: "monitor" })],
          ["addProject", () => edit({ kind: "project" })],
          ["addWebhook", () => edit({ kind: "webhook" })],
          ["newStatusPage", () => edit({ kind: "page" })],
          ["newPost", () => edit({ kind: "post" })],
          ["newMaintenance", () => edit({ kind: "maintenance" })],
        ];
        for (const [label, run] of actions) if (keep(t(label))) out.push({ key: `a:${label}`, section: t("actions"), title: t(label), icon: <Plus size={16} />, run });
      }
      return out;
    },
    [me, monitors, projects, t, navigate, edit],
  );
}
