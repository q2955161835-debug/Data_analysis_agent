"use client";

import { Activity, LogOut } from "lucide-react";

import { useI18n } from "@/components/providers/i18n-provider";
import { SettingsControls } from "@/components/settings-controls";
import { Button } from "@/components/ui";
import { setToken } from "@/lib/api";
import type { UsageSummary as Usage, UserAccount } from "@/lib/contracts";

import { UsageSummary } from "./usage-summary";

export function ProductHeader({
  user,
  usage,
}: {
  user: UserAccount;
  usage: Usage;
}) {
  const { t } = useI18n();

  function logout() {
    setToken(null);
    window.location.assign("/login");
  }

  return (
    <header className="product-header">
      <a className="brand" href="/portal">
        <span className="brand__mark" aria-hidden>
          <Activity size={20} strokeWidth={1.75} />
        </span>
        <span>{t("app.name")}</span>
      </a>
      <div className="product-header__account">
        <UsageSummary usage={usage} />
        <div className="account-copy">
          <strong>{user.email}</strong>
          <span>
            {t("usage.plan")}: {user.plan_code || "—"}
          </span>
        </div>
        <SettingsControls />
        <Button
          type="button"
          variant="ghost"
          icon={<LogOut size={17} aria-hidden />}
          onClick={logout}
        >
          {t("account.logout")}
        </Button>
      </div>
    </header>
  );
}
