import type { ButtonHTMLAttributes, ReactNode } from "react";

type IconButtonProps = Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "aria-label" | "children"
> & {
  label: string;
  icon: ReactNode;
  pressed?: boolean;
};

export function IconButton({
  label,
  icon,
  pressed,
  className = "",
  ...props
}: IconButtonProps) {
  return (
    <button
      type="button"
      className={`ui-icon-button ${className}`.trim()}
      aria-label={label}
      aria-pressed={pressed}
      title={label}
      {...props}
    >
      {icon}
    </button>
  );
}
