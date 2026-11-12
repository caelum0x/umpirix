import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { Button } from "./ui/button";

export function CopyButton({
  text,
  getText,
  label = "Copy",
  onError,
}: {
  /** Static text to copy. Ignored when `getText` is given. */
  text?: string;
  /**
   * Compute the text at click time (e.g. a URL that needs `window.location`).
   * Return null to abort — nothing is copied and `onError` is not called.
   */
  getText?: () => string | null;
  label?: string;
  /** Called when the clipboard write fails or `getText` throws. */
  onError?: (message: string) => void;
}) {
  const [done, setDone] = useState(false);
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      onClick={async () => {
        try {
          const value = getText ? getText() : (text ?? "");
          if (value === null) return;
          await navigator.clipboard.writeText(value);
          setDone(true);
          setTimeout(() => setDone(false), 1400);
        } catch (err) {
          setDone(false);
          onError?.(err instanceof Error ? err.message : "Copy failed");
        }
      }}
    >
      {done ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
      {done ? "Copied" : label}
    </Button>
  );
}
