import { invalidate, useApi, ConfirmDialog, Dropdown, useToast, Check, MoreHorizontal, PageHeader, Row } from "@paulbayfield/ui";
import { useState } from "react";
import { ROLES, api, type AdminUser } from "../../lib/api";
import { useApp } from "../../lib/app";
import { useSettings } from "../../lib/settings";

/** Accounts are created by signing in; admins pick what each one may do. */
export function UsersPage() {
  const { t, f } = useSettings();
  const { me, server } = useApp();
  const toast = useToast();
  const groupAdmins = !!server?.oidc?.adminGroups;
  const users = useApi<AdminUser[]>("/app/users");
  const [deleting, setDeleting] = useState<AdminUser | null>(null);
  const reload = () => {
    invalidate("/app/users");
    users.reload();
  };
  const signOut = async (id: string) => {
    try {
      await api(`/app/users/${encodeURIComponent(id)}/sign-out`, { method: "POST" });
      toast(t("saved"));
    } catch (e) {
      toast((e as Error).message, "error");
    }
  };
  const setRole = async (id: string, role: string) => {
    try {
      await api(`/app/users/${encodeURIComponent(id)}`, { method: "PATCH", body: { role } });
      reload();
      toast(t("saved"));
    } catch (e) {
      toast((e as Error).message, "error");
    }
  };

  return (
    <>
      <PageHeader title={t("users")} hint={groupAdmins ? `${t("usersHint")} ${t("adminsFromGroups", { name: server!.oidc!.name })}` : t("usersHint")} />
      <section>
        <div className="settings-list">
          {(users.data ?? []).map((u) => (
            <div key={u.id} className="settings-list-row">
              <div className="settings-list-main">
                <span>
                  {u.name || u.id} <span className="muted small">@{u.id}</span>
                  {u.id === me.id && <span className="badge">{t("you")}</span>}
                  <span className={`badge${u.role === "admin" ? " good" : ""}`} title={t(`roleHint_${u.role}`)}>
                    {t(`role_${u.role}`)}
                  </span>
                </span>
                <span className="small muted">
                  {u.email ?? "—"} · {u.lastSeenAt ? t("lastSeen", { when: f.relative(u.lastSeenAt) }) : t("neverSeen")}
                </span>
              </div>
              {u.id !== me.id && (
                <Dropdown
                  button={(_, toggle) => (
                    <button className="icon-button small" aria-label={t("more")} onClick={toggle}>
                      <MoreHorizontal size={14} />
                    </button>
                  )}
                >
                  {(close) => (
                    <>
                      <div className="menu-label">{t("role")}</div>
                      {ROLES.map((role) => (
                        <button
                          key={role}
                          className={u.role === role ? "active" : ""}
                          title={t(`roleHint_${role}`)}
                          disabled={groupAdmins && u.role !== role && (role === "admin" || u.role === "admin")}
                          onClick={() => {
                            close();
                            if (u.role !== role) void setRole(u.id, role);
                          }}
                        >
                          {t(`role_${role}`)}
                          {u.role === role && <Check size={14} />}
                        </button>
                      ))}
                      <div className="menu-separator" />
                      <button
                        onClick={() => {
                          close();
                          void signOut(u.id);
                        }}
                      >
                        {t("signOutEverywhere")}
                      </button>
                      <div className="menu-separator" />
                      <button
                        className="danger"
                        onClick={() => {
                          close();
                          setDeleting(u);
                        }}
                      >
                        {t("deleteUser")}
                      </button>
                    </>
                  )}
                </Dropdown>
              )}
            </div>
          ))}
        </div>
      </section>
      {deleting && (
        <ConfirmDialog
          title={t("deleteUser")}
          text={t("deleteUserConfirm", { name: deleting.name || deleting.id })}
          word={deleting.id}
          action={t("delete")}
          onConfirm={async () => {
            await api(`/app/users/${encodeURIComponent(deleting.id)}`, { method: "DELETE" });
            reload();
          }}
          onClose={() => setDeleting(null)}
        />
      )}
    </>
  );
}

/** Status's rows on the shared About page. */
export function AboutRows() {
  const { t } = useSettings();
  const { server } = useApp();
  return <Row label={t("checksFrom")} hint={t("checksFromText", { days: server?.retentionDays ?? 30 })} />;
}
