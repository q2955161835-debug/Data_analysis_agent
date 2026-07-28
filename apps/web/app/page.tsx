"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

import { useI18n } from "@/components/providers/i18n-provider";
import { getToken } from "@/lib/api";

export default function Home() {
  const router = useRouter();
  const { t } = useI18n();

  useEffect(() => {
    router.replace(getToken() ? "/portal" : "/login");
  }, [router]);

  return (
    <main className="route-loading">
      <p role="status">{t("common.loading")}</p>
    </main>
  );
}
