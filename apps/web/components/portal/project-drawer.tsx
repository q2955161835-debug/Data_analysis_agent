"use client";

import {
  useRef,
  useState,
  type FormEvent,
  type RefObject,
} from "react";

import { useI18n } from "@/components/providers/i18n-provider";
import { Button, Drawer, Select } from "@/components/ui";
import { ApiError, api } from "@/lib/api";
import type { BusinessLine, Project } from "@/lib/contracts";

export function ProjectDrawer({
  open,
  onClose,
  onCreated,
  triggerRef,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (project: Project) => void;
  triggerRef: RefObject<HTMLButtonElement | null>;
}) {
  const { t } = useI18n();
  const nameRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState("");
  const [businessLine, setBusinessLine] =
    useState<BusinessLine>("survey");
  const [pending, setPending] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setPending(true);
    setErrorKey(null);
    try {
      const project = await api<Project>("/projects", {
        method: "POST",
        body: JSON.stringify({
          name,
          business_line: businessLine,
        }),
      });
      onCreated(project);
      setName("");
      setBusinessLine("survey");
      onClose();
    } catch (error) {
      setErrorKey(
        error instanceof ApiError
          ? error.messageKey
          : "errors.generic.request",
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <Drawer
      open={open}
      title={t("portal.newProject")}
      closeLabel={t("common.close")}
      backdropCloseLabel={t("portal.closeCreateBackdrop")}
      onClose={onClose}
      initialFocusRef={nameRef}
      returnFocusRef={triggerRef}
    >
      <form className="project-form" onSubmit={submit}>
        <label className="project-field">
          <span>{t("portal.projectName")}</span>
          <input
            ref={nameRef}
            value={name}
            onChange={(event) => setName(event.target.value)}
            required
            maxLength={200}
          />
        </label>
        <Select
          label={t("portal.businessLine")}
          value={businessLine}
          onChange={(event) =>
            setBusinessLine(event.target.value as BusinessLine)
          }
          options={[
            { value: "survey", label: t("business.survey") },
            {
              value: "econometrics",
              label: t("business.econometrics"),
            },
            { value: "scraping", label: t("business.scraping") },
            { value: "enterprise", label: t("business.enterprise") },
          ]}
        />
        {errorKey ? (
          <p className="form-error" role="alert">
            {t("portal.createError")}: {t(errorKey)}
          </p>
        ) : null}
        <div className="project-form__actions">
          <Button type="button" variant="ghost" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" pending={pending}>
            {pending ? t("portal.createPending") : t("portal.newProject")}
          </Button>
        </div>
      </form>
    </Drawer>
  );
}
