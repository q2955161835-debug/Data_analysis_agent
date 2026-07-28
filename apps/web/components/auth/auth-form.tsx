"use client";

import { Network } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";

import { useI18n } from "@/components/providers/i18n-provider";
import { SettingsControls } from "@/components/settings-controls";
import { Button } from "@/components/ui";
import { ApiError, api, setToken, type FieldErrors } from "@/lib/api";

type AuthMode = "login" | "register";

type TokenResponse = {
  access_token: string;
  token_type: string;
  user: {
    id: number;
    email: string;
    display_name: string;
    plan_code: string;
  };
};

export function AuthForm({ mode }: { mode: AuthMode }) {
  const router = useRouter();
  const { t } = useI18n();
  const [pending, setPending] = useState(false);
  const [messageKey, setMessageKey] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const isRegister = mode === "register";

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setMessageKey(null);
    setFieldErrors({});
    const form = new FormData(event.currentTarget);
    const payload = {
      ...(isRegister
        ? { display_name: String(form.get("display_name") ?? "") }
        : {}),
      email: String(form.get("email") ?? ""),
      password: String(form.get("password") ?? ""),
    };

    try {
      const result = await api<TokenResponse>(`/auth/${mode}`, {
        method: "POST",
        body: JSON.stringify(payload),
      });
      setToken(result.access_token);
      router.replace("/portal");
    } catch (error) {
      if (error instanceof ApiError) {
        setMessageKey(error.messageKey);
        setFieldErrors(error.fieldErrors);
      } else {
        console.error("Authentication request failed", error);
        setMessageKey("errors.generic.request");
      }
    } finally {
      setPending(false);
    }
  }

  return (
    <main className="auth-page">
      <div className="auth-texture" aria-hidden />
      <header className="auth-topbar">
        <Link className="brand" href="/">
          <span className="brand__mark" aria-hidden>
            <Network size={22} strokeWidth={1.75} />
          </span>
          <span>{t("app.name")}</span>
        </Link>
        <SettingsControls />
      </header>

      <section className="auth-stage" aria-labelledby="auth-title">
        <div className="auth-intro">
          <span className="auth-intro__eyebrow">{t("app.name")}</span>
          <p>{t("app.tagline")}</p>
        </div>
        <div className="auth-panel">
          <div className="auth-panel__heading">
            <span className="brand__mark brand__mark--large" aria-hidden>
              <Network size={28} strokeWidth={1.75} />
            </span>
            <div>
              <h1 id="auth-title">{t(`auth.${mode}.title`)}</h1>
              <p>{t(`auth.${mode}.description`)}</p>
            </div>
          </div>

          <form className="auth-form" onSubmit={handleSubmit} noValidate>
            {isRegister ? (
              <AuthField
                label={t("auth.displayName")}
                name="display_name"
                autoComplete="name"
                errorKey={fieldErrors.display_name}
              />
            ) : null}
            <AuthField
              label={t("auth.email")}
              name="email"
              type="email"
              autoComplete="email"
              required
              errorKey={fieldErrors.email}
            />
            <AuthField
              label={t("auth.password")}
              name="password"
              type="password"
              autoComplete={isRegister ? "new-password" : "current-password"}
              required
              minLength={isRegister ? 8 : undefined}
              errorKey={fieldErrors.password}
            />

            {messageKey ? (
              <div className="auth-error" role="alert" aria-live="polite">
                {t(messageKey)}
              </div>
            ) : null}

            <Button className="auth-submit" type="submit" pending={pending}>
              {t(
                pending
                  ? `auth.${mode}.pending`
                  : `auth.${mode}.submit`,
              )}
            </Button>
          </form>

          <p className="auth-switch">
            {t(`auth.${mode}.switch`)}{" "}
            <Link href={isRegister ? "/login" : "/register"}>
              {t(`auth.${mode}.switchAction`)}
            </Link>
          </p>
        </div>
      </section>
    </main>
  );
}

function AuthField({
  label,
  name,
  errorKey,
  ...props
}: {
  label: string;
  name: string;
  errorKey?: string;
} & React.InputHTMLAttributes<HTMLInputElement>) {
  const { t } = useI18n();
  const errorId = `${name}-error`;
  return (
    <label className="auth-field">
      <span>{label}</span>
      <input
        name={name}
        aria-invalid={Boolean(errorKey)}
        aria-describedby={errorKey ? errorId : undefined}
        {...props}
      />
      {errorKey ? (
        <span className="auth-field__error" id={errorId}>
          {t(errorKey)}
        </span>
      ) : null}
    </label>
  );
}
