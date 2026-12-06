import type { Metadata } from "next";
import { site } from "./site";

export interface DocPage {
  href: string;
  title: string;
  /** One sentence, used for the page's meta description and the section index. */
  description: string;
}

export interface DocSection {
  title: string;
  pages: DocPage[];
}

/**
 * Every docs page, in reading order. The sidebar, the previous/next links, page metadata and the
 * sitemap all come from this list, so a new page only needs an entry here and its page.mdx.
 */
export const docs: DocSection[] = [
  {
    title: "Getting started",
    pages: [
      {
        href: "/docs",
        title: "Introduction",
        description: "What open-bot is, the problem it solves, and how these docs are organized.",
      },
      {
        href: "/docs/concepts",
        title: "Core concepts",
        description:
          "The vocabulary used everywhere else: teammates, chats, runs, threads, screens, leases and tools.",
      },
      {
        href: "/docs/quickstart",
        title: "Run it locally",
        description:
          "Start Postgres, the computer, the worker and the web app on your own machine.",
      },
      {
        href: "/docs/chatgpt",
        title: "Use it from ChatGPT",
        description:
          "Make ChatGPT or your dot the chief of staff that hands work to your teammates: connect, allow, instructions, rules and alerts.",
      },
    ],
  },
  {
    title: "Architecture",
    pages: [
      {
        href: "/docs/architecture",
        title: "System overview",
        description:
          "The six processes, how they talk to each other, and the design decisions behind the shape.",
      },
      {
        href: "/docs/architecture/web-app",
        title: "Web app",
        description:
          "The Next.js app: authentication, the API, byte routes and the live event stream.",
      },
      {
        href: "/docs/architecture/worker",
        title: "Worker",
        description:
          "The always-on Node service that runs teammates, their tools, schedules and approvals.",
      },
      {
        href: "/docs/architecture/computer",
        title: "The computer and botd",
        description:
          "The shared Linux machine: its image, users, screens, leases, cookie sync and apply guard.",
      },
      {
        href: "/docs/architecture/agent-runtime",
        title: "Agent runtime",
        description:
          "How the worker drives Codex app-server: threads, turns, dynamic tools and instructions.",
      },
      {
        href: "/docs/architecture/data",
        title: "Data and events",
        description:
          "The Postgres schema, the run queue, the append-only event log and the NOTIFY channels.",
      },
      {
        href: "/docs/architecture/database",
        title: "The database",
        description:
          "Conventions, who writes each table, advisory locks, migrations, failed queries and lost connections.",
      },
      {
        href: "/docs/architecture/model-logs",
        title: "Model logs and usage",
        description:
          "Every model request and Codex message the worker records, how usage is counted from them, and how long they are kept.",
      },
      {
        href: "/docs/architecture/pages",
        title: "The pages service",
        description:
          "Where pages are stored, how they are checked, and how a separate origin keeps them away from your session.",
      },
      {
        href: "/docs/architecture/desktop-and-egress",
        title: "Desktop app and egress",
        description:
          "The Electron shell and the multiplexed tunnel that sends browser traffic out through your Mac.",
      },
      {
        href: "/docs/architecture/mobile",
        title: "Android app",
        description:
          "The Expo client: its parts, session and lock, live stream, push, WebView viewers and phone connection.",
      },
      {
        href: "/docs/architecture/chatgpt",
        title: "ChatGPT integration",
        description:
          "How ChatGPT signs in, the MCP tools and events it uses, the phone fallback, the chief-of-staff skill and the trust boundary.",
      },
    ],
  },
  {
    title: "Operate",
    pages: [
      {
        href: "/docs/security",
        title: "Security model",
        description:
          "Trust boundaries, secrets, what each part can reach, and the risks that remain.",
      },
      {
        href: "/docs/deployment",
        title: "Deployment",
        description: "Run open-bot in the cloud: services, networking, secrets and first sign-in.",
      },
      {
        href: "/docs/development",
        title: "Development",
        description:
          "The monorepo layout, checks, test suites and the conventions the code follows.",
      },
    ],
  },
  {
    title: "Reference",
    pages: [
      {
        href: "/docs/reference/tools",
        title: "Teammate tools",
        description: "Every tool a teammate can call, what it does and who may call it.",
      },
      {
        href: "/docs/reference/http-api",
        title: "Internal APIs",
        description:
          "The worker's internal API, botd's API, their sockets and the public endpoints.",
      },
      {
        href: "/docs/reference/configuration",
        title: "Configuration",
        description: "Every environment variable for the web app, the worker and the computer.",
      },
    ],
  },
];

export const allDocs: DocPage[] = docs.flatMap((section) => section.pages);

export function docPage(href: string): DocPage {
  const page = allDocs.find((entry) => entry.href === href);
  if (!page) throw new Error(`${href} is not listed in src/lib/docs.ts`);
  return page;
}

export function sectionOf(href: string): DocSection | undefined {
  return docs.find((section) => section.pages.some((page) => page.href === href));
}

/** A page's metadata, from its entry above. Every page.mdx exports `metadata = docMetadata(href)`. */
export function docMetadata(href: string): Metadata {
  const page = docPage(href);
  const title = href === "/docs" ? "open-bot documentation" : `${page.title} - open-bot docs`;
  return {
    title: { absolute: title },
    description: page.description,
    alternates: { canonical: href },
    openGraph: {
      type: "article",
      url: href,
      siteName: site.name,
      title,
      description: page.description,
    },
    twitter: { card: "summary_large_image", title, description: page.description },
  };
}

/** Where a page's source lives on GitHub, for "Edit this page". */
export function sourceUrl(href: string): string {
  return `${site.github}/blob/main/apps/site/src/app${href}/page.mdx`;
}
