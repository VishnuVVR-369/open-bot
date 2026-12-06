import type { MDXComponents } from "mdx/types";
import Link from "next/link";
import type { ComponentPropsWithoutRef } from "react";
import { CodeTitle } from "@/components/docs/code-title";
import { Callout, Figure, Glossary, SchemaMap, SectionCards } from "@/components/docs/content";
import * as diagrams from "@/components/docs/diagrams";

function heading(Tag: "h2" | "h3" | "h4") {
  return function Heading({ id, children, ...props }: ComponentPropsWithoutRef<"h2">) {
    return (
      <Tag id={id} {...props}>
        {id ? (
          <a href={`#${id}`} className="anchor">
            {children}
          </a>
        ) : (
          children
        )}
      </Tag>
    );
  };
}

const components: MDXComponents = {
  h2: heading("h2"),
  h3: heading("h3"),
  h4: heading("h4"),
  // Links between docs pages navigate on the client.
  a: ({ href = "", ...props }) =>
    href.startsWith("/") ? <Link href={href} {...props} /> : <a href={href} {...props} />,
  // A titled `text` block is text to read or paste, so its title bar gets a copy button; code,
  // diagrams (`plaintext`) and commands keep a plain title.
  figcaption: (props) =>
    "data-rehype-pretty-code-title" in props &&
    (props as Record<string, unknown>)["data-language"] === "text" ? (
      <CodeTitle {...props} />
    ) : (
      <figcaption {...props} />
    ),
  table: (props) => (
    <div className="table-wrap">
      <table {...props} />
    </div>
  ),
  Callout,
  Figure,
  Glossary,
  SchemaMap,
  SectionCards,
  ...diagrams,
};

export function useMDXComponents(): MDXComponents {
  return components;
}
