// Device preferences, kept in localStorage: the shared ones (theme, language, layout) from
// @paulbayfield/ui, plus Status's own (grouping by project, the chart's range).

import { createSettings, type BaseSettings } from "@paulbayfield/ui";
import { strings, type StringKey } from "./i18n";
import { statusFormats } from "./formats";

export type { Theme } from "@paulbayfield/ui";

export interface Settings extends BaseSettings {
  /** Group the overview by project. */
  groupByProject: boolean;
  /** The latency chart's range. */
  chartRange: "24h" | "7d" | "30d";
}

const store = createSettings<Settings, StringKey, ReturnType<typeof statusFormats>>({
  app: "status",
  defaults: { groupByProject: true, chartRange: "24h" },
  strings,
  formats: statusFormats,
});

export const SettingsProvider = store.SettingsProvider;
export const useSettings = store.useSettings;
