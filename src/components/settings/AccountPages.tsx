// Status's rows in the shared Preferences page, and its Data page (the profile and security pages
// are the shared ones).

import { Download, PageHeader, Row, Switch } from "@paulbayfield/ui";
import { useSettings } from "../../lib/settings";

export function GroupByProject() {
  const { t, settings, update } = useSettings();
  return (
    <section className="settings-rows">
      <Row label={t("groupByProject")} hint={t("groupByProjectHint")}>
        <Switch checked={settings.groupByProject} onChange={(groupByProject) => update({ groupByProject })} label={t("groupByProject")} />
      </Row>
    </section>
  );
}

export function DataPage() {
  const { t } = useSettings();
  return (
    <>
      <PageHeader title={t("data")} hint={t("dataHint")} />
      <section className="settings-rows">
        <Row label={t("export")} hint={t("exportHint")}>
          <a className="text-button" href="/api/app/export" download>
            <Download size={14} />
            {t("download")}
          </a>
        </Row>
      </section>
    </>
  );
}
