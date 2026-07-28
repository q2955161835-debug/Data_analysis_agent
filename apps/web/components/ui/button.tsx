import {
  forwardRef,
  type ButtonHTMLAttributes,
  type ReactNode,
} from "react";

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "ghost" | "danger";
  pending?: boolean;
  icon?: ReactNode;
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  function Button(
    {
      variant = "primary",
      pending = false,
      icon,
      className = "",
      disabled,
      children,
      ...props
    },
    ref,
  ) {
    return (
      <button
        ref={ref}
        className={`ui-button ui-button--${variant} ${className}`.trim()}
        disabled={disabled || pending}
        aria-busy={pending || undefined}
        {...props}
      >
        {icon ? <span className="ui-button__icon">{icon}</span> : null}
        <span>{children}</span>
      </button>
    );
  },
);
