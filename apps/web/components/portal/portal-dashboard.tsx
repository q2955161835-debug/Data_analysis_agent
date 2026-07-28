"use client";

import { Plus } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { useI18n } from "@/components/providers/i18n-provider";
import { Button, ErrorState } from "@/components/ui";
import { ApiError, api } from "@/lib/api";
import type { Project, UsageSummary, UserAccount } from "@/lib/contracts";

import { ProductHeader } from "./product-header";
import { ProjectDrawer } from "./project-drawer";
import { ProjectTable } from "./project-table";

type PortalData = {
  user: UserAccount;
  usage: UsageSummary;
  projects: Project[];
};

export function PortalDashboard() {
  const { t } = useI18n();
  const [data, setData] = useState<PortalData | null>(null);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [reload, setReload] = useState(0);
  const drawerOpenerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let current = true;
    setErrorKey(null);
    Promise.all([
      api<UserAccount>("/me"),
      api<UsageSummary>("/me/usage"),
      api<Project[]>("/projects"),
    ])
      .then(([user, usage, projects]) => {
        if (current) setData({ user, usage, projects });
      })
      .catch((error) => {
        if (!current) return;
        setErrorKey(
          error instanceof ApiError
            ? error.messageKey
            : "errors.generic.request",
        );
      });
    return () => {
      current = false;
    };
  }, [reload]);

  const retry = useCallback(() => {
    setData(null);
    setReload((value) => value + 1);
  }, []);

  if (errorKey) {
    return (
      <main className="portal-state">
        <ErrorState
          title={t("portal.loadError")}
          description={t(errorKey)}
          actionLabel={t("common.retry")}
          onRetry={retry}
        />
      </main>
    );
  }
  if (!data) {
    return (
      <main className="portal-state">
        <p role="status">{t("portal.loading")}</p>
      </main>
    );
  }

  return (
    <div className="portal-shell">
      <ProductHeader user={data.user} usage={data.usage} />
      <main className="portal-main">
        <div className="portal-heading">
          <div>
            <p className="portal-eyebrow">{t("app.tagline")}</p>
            <h1>{t("portal.title")}</h1>
            <p>{t("portal.description")}</p>
          </div>
          <Button
            type="button"
            icon={<Plus size={17} aria-hidden />}
            onClick={(event) => {
              drawerOpenerRef.current = event.currentTarget;
              setDrawerOpen(true);
            }}
          >
            {t("portal.newProject")}
          </Button>
        </div>
        <ProjectTable
          projects={data.projects}
          onCreate={(opener) => {
            drawerOpenerRef.current = opener;
            setDrawerOpen(true);
          }}
        />
      </main>
      <ProjectDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        triggerRef={drawerOpenerRef}
        onCreated={(project) =>
          setData((current) =>
            current
              ? { ...current, projects: [...current.projects, project] }
              : current,
          )
        }
      />
    </div>
  );
}
