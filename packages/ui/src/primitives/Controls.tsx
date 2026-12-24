import { useId, type ReactNode } from "react";

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  icon?: ReactNode;
}

export interface SegmentedControlProps<T extends string> {
  value: T;
  options: ReadonlyArray<SegmentedOption<T>>;
  onChange: (value: T) => void;
  label: string;
  className?: string;
  /** Control height. "md" is the default 26px row; "sm" is the 22px compact row. */
  size?: "sm" | "md";
  /** Stretch to the width of the container and share the width across options. */
  fullWidth?: boolean;
  disabled?: boolean;
}

/** A quiet radio group drawn as buttons: --color-well track, --color-surface active. The arrow keys choose, as in any radio group. */
export function SegmentedControl<T extends string>({ value, options, onChange, label, className, size = "md", fullWidth = false, disabled = false }: SegmentedControlProps<T>) {
  const at = options.findIndex((o) => o.value === value);
  return (
    <div
      className={["ck-segmented", className].filter(Boolean).join(" ")}
      role="radiogroup"
      aria-label={label}
      data-size={size}
      data-full-width={fullWidth || undefined}
    >
      {options.map((opt, i) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={active}
            className="ck-segmented__item"
            data-active={active || undefined}
            disabled={disabled}
            tabIndex={active || (at < 0 && i === 0) ? 0 : -1}
            onClick={() => {
              if (!active) onChange(opt.value);
            }}
            onKeyDown={(e) => {
              const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
              if (!step) return;
              e.preventDefault();
              const to = (i + step + options.length) % options.length;
              (e.currentTarget.parentElement?.children[to] as HTMLElement | undefined)?.focus();
              onChange(options[to]!.value);
            }}
          >
            {opt.icon}
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

export interface SwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  disabled?: boolean;
  id?: string;
}

/** A native checkbox dressed as a switch: token bound track and thumb. */
export function Switch({ checked, onChange, label, disabled, id }: SwitchProps) {
  const auto = useId();
  const inputId = id ?? auto;
  return (
    <span className="ck-switch">
      <input
        id={inputId}
        type="checkbox"
        role="switch"
        className="ck-switch__input"
        checked={checked}
        disabled={disabled}
        aria-label={label}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="ck-switch__track" aria-hidden="true">
        <span className="ck-switch__thumb" />
      </span>
    </span>
  );
}

export interface TabsProps<T extends string> {
  value: T;
  tabs: ReadonlyArray<{ value: T; label: string; icon?: ReactNode }>;
  onChange: (value: T) => void;
  label: string;
  /** "vertical" puts one under another. Up and Down then go through them, as Left and Right do in a row. */
  orientation?: "horizontal" | "vertical";
  className?: string;
}

/** Tabs with a 2px accent line on the open one: under it in a row, before it in a column. */
export function Tabs<T extends string>({ value, tabs, onChange, label, orientation = "horizontal", className }: TabsProps<T>) {
  const [back, on] = orientation === "vertical" ? ["ArrowUp", "ArrowDown"] : ["ArrowLeft", "ArrowRight"];
  return (
    <div className={["ck-tabs", className].filter(Boolean).join(" ")} role="tablist" aria-label={label} aria-orientation={orientation}>
      {tabs.map((tab, i) => {
        const active = tab.value === value;
        return (
          <button
            key={tab.value}
            type="button"
            role="tab"
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            className="ck-tabs__tab"
            data-active={active || undefined}
            onClick={() => onChange(tab.value)}
            onKeyDown={(e) => {
              if (e.key !== back && e.key !== on) return;
              e.preventDefault();
              const next = (i + (e.key === on ? 1 : -1) + tabs.length) % tabs.length;
              // The focus goes along, or it would stay on a tab that is no longer the open one.
              (e.currentTarget.parentElement?.children[next] as HTMLElement | undefined)?.focus();
              onChange(tabs[next]!.value);
            }}
          >
            {tab.icon}
            {tab.label}
          </button>
        );
      })}
    </div>
  );
}

export interface TooltipProps {
  label: string;
  children: ReactNode;
}

/** A quiet title tooltip, plus a real accessible description when needed. */
export function Tooltip({ label, children }: TooltipProps) {
  return (
    <span className="ck-tooltip" title={label} data-tooltip={label}>
      {children}
    </span>
  );
}
