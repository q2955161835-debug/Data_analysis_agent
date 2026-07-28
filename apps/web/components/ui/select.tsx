import { useId, type SelectHTMLAttributes } from "react";

export type SelectOption = {
  value: string;
  label: string;
};

type SelectProps = SelectHTMLAttributes<HTMLSelectElement> & {
  label: string;
  options: SelectOption[];
  compact?: boolean;
};

export function Select({
  label,
  options,
  compact = false,
  className = "",
  id,
  ...props
}: SelectProps) {
  const generatedId = useId();
  const selectId = id ?? generatedId;

  return (
    <label
      className={`ui-select ${compact ? "ui-select--compact" : ""}`.trim()}
      htmlFor={selectId}
    >
      <span className="ui-select__label">{label}</span>
      <select
        id={selectId}
        className={`ui-select__control ${className}`.trim()}
        {...props}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}
