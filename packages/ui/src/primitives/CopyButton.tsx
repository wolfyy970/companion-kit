import { useCallback, useEffect, useRef, useState } from "react";
import { Tick01Icon, Copy01Icon } from "@hugeicons/core-free-icons";
import { Button, type ButtonProps } from "./Button.js";

export interface CopyButtonProps extends Omit<ButtonProps, "onClick" | "icon" | "children" | "onCopy"> {
  /** The exact text to copy. */
  value: string;
  label?: string;
  copiedLabel?: string;
  /** Host hook for the clipboard write; defaults to navigator.clipboard if present. */
  onCopy?: (value: string) => void | Promise<void>;
  onCopied?: () => void;
  onError?: (error: unknown) => void;
}

/** Copies text and flips to "Copied" for two seconds. No transport lives here. */
export function CopyButton({ value, label = "Copy", copiedLabel = "Copied", onCopy, onCopied, onError, variant = "secondary", size = "sm", ...rest }: CopyButtonProps) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const copy = useCallback(async () => {
    try {
      if (onCopy) await onCopy(value);
      else if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        await navigator.clipboard.writeText(value);
      } else {
        throw new Error("Clipboard is unavailable in this environment");
      }
      setCopied(true);
      onCopied?.();
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 2000);
    } catch (err) {
      onError?.(err);
    }
  }, [value, onCopy, onCopied, onError]);

  return (
    <Button
      {...rest}
      variant={variant}
      size={size}
      icon={copied ? Tick01Icon : Copy01Icon}
      aria-live="polite"
      onClick={() => void copy()}
    >
      {copied ? copiedLabel : label}
    </Button>
  );
}
