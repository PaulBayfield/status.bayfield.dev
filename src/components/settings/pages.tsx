// Status's settings: the shared pages from @paulbayfield/ui with Status's rows in them, plus Data and
// (for admins) Users. And Status's own shortcuts, listed with the shared ones.

import {
  AboutPage,
  Database,
  Info,
  Keyboard,
  PreferencesPage,
  ProfilePage,
  SecurityPage,
  ShortcutsPage,
  Shield,
  Sliders,
  UserIcon,
  Users,
  type AppShortcut,
  type SettingsGroup,
} from "@paulbayfield/ui";
import type { AppContextValue } from "../../lib/app";
import { useSettings } from "../../lib/settings";
import { DataPage, GroupByProject } from "./AccountPages";
import { AboutRows, UsersPage } from "./AdminPages";

export function useShortcuts(actions: { add?: () => void; edit?: () => void; check?: () => void; overview: () => void }): AppShortcut[] {
  const { t } = useSettings();
  return [
    { keys: ["N"], label: t("scNewMonitor"), key: "n", run: actions.add },
    { keys: ["E"], label: t("scEdit"), key: "e", run: actions.edit },
    { keys: ["R"], label: t("scCheckNow"), key: "r", run: actions.check },
    { keys: ["G"], label: t("scOverview"), key: "g", run: actions.overview },
  ];
}

export function useSettingsPages({ me, server }: AppContextValue, shortcuts: AppShortcut[]): SettingsGroup[] {
  const { t } = useSettings();
  const provider = server?.oidc?.name;
  return [
    {
      label: t("settings"),
      items: [
        { id: "profile", label: t("profile"), icon: <UserIcon />, render: () => <ProfilePage provider={provider} /> },
        {
          id: "preferences",
          label: t("preferences"),
          icon: <Sliders />,
          render: () => (
            <PreferencesPage appName={t("appName")}>
              <GroupByProject />
            </PreferencesPage>
          ),
        },
        { id: "security", label: t("security"), icon: <Shield />, render: () => <SecurityPage provider={provider} /> },
        { id: "data", label: t("data"), icon: <Database />, render: () => <DataPage /> },
      ],
    },
    {
      label: t("appName"),
      items: [
        { id: "shortcuts", label: t("shortcuts"), icon: <Keyboard />, render: () => <ShortcutsPage shortcuts={shortcuts} panel /> },
        ...(me.role === "admin" ? [{ id: "users", label: t("users"), icon: <Users />, render: () => <UsersPage /> }] : []),
        {
          id: "about",
          label: t("about"),
          icon: <Info />,
          render: () => (
            <AboutPage appName={t("appName")} description={t("aboutText")} repo="PaulBayfield/status.bayfield.dev">
              <AboutRows />
            </AboutPage>
          ),
        },
      ],
    },
  ];
}
