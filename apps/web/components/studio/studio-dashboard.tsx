"use client";

import { useCallback, useEffect, useState } from "react";

import { useI18n } from "@/components/providers/i18n-provider";
import { ProductHeader } from "@/components/portal/product-header";
import { ErrorState } from "@/components/ui";
import { ApiError, api } from "@/lib/api";
import type {
  AdminEscalation,
  AdminUser,
  AuditLog,
  UsageSummary,
  UserAccount,
} from "@/lib/contracts";

import { StudioTables } from "./studio-tables";

type StudioData = {
  user: UserAccount;
  usage: UsageSummary;
  escalations: AdminEscalation[];
  audit: AuditLog[];
  users: AdminUser[];
};

export function StudioDashboard() {
  const { t } = useI18n();
  const [data, setData] = useState<StudioData | null>(null);
  const [forbidden, setForbidden] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let current = true;
    setData(null);
    setForbidden(false);
    setError(null);
    Promise.all([
      api<UserAccount>("/me"),
      api<UsageSummary>("/me/usage"),
      api<AdminEscalation[]>("/admin/escalations"),
      api<AuditLog[]>("/admin/audit?limit=100"),
      api<AdminUser[]>("/admin/users"),
    ])
      .then(([user, usage, escalations, audit, users]) => {
        if (current) setData({ user, usage, escalations, audit, users });
      })
      .catch((reason: unknown) => {
        if (!current) return;
        if (reason instanceof ApiError && reason.status === 403) {
          setForbidden(true);
          return;
        }
        setError(
          reason instanceof ApiError
            ? reason.messageKey
            : "errors.generic.request",
        );
      });
    return () => {
      current = false;
    };
  }, [reload]);

  const retry = useCallback(() => setReload((value) => value + 1), []);

  if (forbidden) {
    return (
      <main className="studio-state">
        <ErrorState
          title={t("studio.forbiddenTitle")}
          description={t("studio.forbiddenDescription")}
        />
      </main>
    );
  }
  if (error) {
    return (
      <main className="studio-state">
        <ErrorState
          title={t("studio.loadError")}
          description={t(error)}
          actionLabel={t("common.retry")}
          onRetry={retry}
        />
      </main>
    );
  }
  if (!data) {
    return (
      <main className="studio-state">
        <p role="status">{t("studio.loading")}</p>
      </main>
    );
  }
  return (
    <div className="studio-shell">
      <ProductHeader user={data.user} usage={data.usage} />
      <main className="studio-main">
        <header className="studio-heading">
          <p className="portal-eyebrow">{t("app.tagline")}</p>
          <h1>{t("studio.title")}</h1>
          <p>{t("studio.description")}</p>
        </header>
        <StudioTables
          escalations={data.escalations}
          audit={data.audit}
          users={data.users}
        />
      </main>
    </div>
  );
}
