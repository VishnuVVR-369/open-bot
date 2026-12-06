"use client";

import { type ComponentPropsWithoutRef, useEffect, useRef, useState } from "react";

/** How long "Copied" or "Copy failed" stays announced before the status clears. */
const STATUS_MS = 1600;

/**
 * A titled `text` block's title bar, with a button that copies the block: rehype-pretty-code
 * renders the title as a figcaption just before the block's `pre`, in the same figure. The button
 * keeps its label, so it doesn't change width; the result is announced in a status beside it.
 */
export function CodeTitle({ children, ...props }: ComponentPropsWithoutRef<"figcaption">) {
  const ref = useRef<HTMLElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const [status, setStatus] = useState<"" | "Copied" | "Copy failed">("");
  useEffect(() => () => window.clearTimeout(timer.current), []);

  async function copy() {
    window.clearTimeout(timer.current);
    setStatus("");
    const code = ref.current?.closest("figure")?.querySelector("pre code");
    let result: "Copied" | "Copy failed" = "Copy failed";
    try {
      if (code?.textContent) {
        await navigator.clipboard.writeText(code.textContent.replace(/\n$/, ""));
        result = "Copied";
      }
    } catch {
      // No clipboard permission, or the page isn't focused: say so instead of failing silently.
    }
    setStatus(result);
    timer.current = window.setTimeout(() => setStatus(""), STATUS_MS);
  }

  return (
    <figcaption ref={ref} {...props}>
      <span className="min-w-0 truncate">{children}</span>
      <span className="code-copy-group">
        <span role="status" className="code-copy-status" data-status={status || undefined}>
          {status}
        </span>
        <button type="button" onClick={() => void copy()} className="code-copy">
          Copy
        </button>
      </span>
    </figcaption>
  );
}
