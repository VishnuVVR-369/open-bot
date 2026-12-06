"use client";

import { type ComponentPropsWithoutRef, useRef, useState } from "react";

/**
 * A code block's title bar, with a button that copies the block: rehype-pretty-code renders the
 * title as a figcaption just before the block's `pre`, in the same figure.
 */
export function CodeTitle({ children, ...props }: ComponentPropsWithoutRef<"figcaption">) {
  const ref = useRef<HTMLElement>(null);
  const [copied, setCopied] = useState(false);
  async function copy() {
    const code = ref.current?.closest("figure")?.querySelector("pre code");
    if (!code?.textContent) return;
    await navigator.clipboard.writeText(code.textContent.replace(/\n$/, ""));
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  }
  return (
    <figcaption ref={ref} {...props}>
      <span className="min-w-0 truncate">{children}</span>
      <button type="button" onClick={() => void copy()} className="code-copy">
        <span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
      </button>
    </figcaption>
  );
}
