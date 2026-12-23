import type { ReactNode } from "react";
import { Alert02Icon, Cancel01Icon, Tick02Icon } from "@hugeicons/core-free-icons";
import { Icon } from "./Icon.js";

export type ProgressStepStatus = "pending" | "active" | "done" | "error";

export interface ProgressStep {
  id: string;
  label: string;
  status: ProgressStepStatus;
  /** Optional short line under the label. */
  detail?: string;
}

export interface ProgressTrackerProps {
  steps: ReadonlyArray<ProgressStep>;
  /** Small heading above the list. */
  title?: ReactNode;
  /** Accessible list label. */
  label?: string;
  className?: string;
}

/**
 * A compact multi-step progress indicator. The step status is carried by the
 * glyph and an aria-label; status color is used only on the small glyph.
 */
export function ProgressTracker({ steps, title, label = "Progress", className }: ProgressTrackerProps) {
  const done = steps.filter((s) => s.status === "done").length;
  return (
    <div className={["ck-progress", className].filter(Boolean).join(" ")} data-progress>
      {title ? (
        <div className="ck-progress__head">
          <span className="ck-progress__title">{title}</span>
          <span className="ck-progress__count ck-num">
            {done} of {steps.length}
          </span>
        </div>
      ) : null}
      <ol className="ck-progress__list" aria-label={label}>
        {steps.map((step) => (
          <li key={step.id} className="ck-progress__item" data-status={step.status} aria-current={step.status === "active" ? "step" : undefined}>
            <span className="ck-progress__glyph" data-tone={step.status === "pending" ? "neutral" : step.status === "active" ? "accent" : step.status === "done" ? "ok" : "danger"} aria-hidden="true">
              {step.status === "done" ? (
                <Icon icon={Tick02Icon} size={12} />
              ) : step.status === "error" ? (
                <Icon icon={Alert02Icon} size={12} />
              ) : step.status === "active" ? (
                <span className="ck-progress__dot" />
              ) : (
                <Icon icon={Cancel01Icon} size={10} />
              )}
            </span>
            <span className="ck-progress__text">
              <span className="ck-progress__label">{step.label}</span>
              {step.detail ? <span className="ck-progress__detail">{step.detail}</span> : null}
            </span>
            <span className="ck-visually-hidden">{step.status}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}
