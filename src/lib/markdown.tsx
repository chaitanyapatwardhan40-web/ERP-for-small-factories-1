import type { ReactNode } from "react";
import Link from "@/components/ui/link";

/**
 * A small markdown renderer for our own files (changelog, help): headings,
 * paragraphs, bullet and numbered lists, bold, code and links. Nothing is
 * passed through as HTML, so content stays plain text.
 */
export function Markdown({ text }: { text: string }) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const out: ReactNode[] = [];
  let list: { kind: "ul" | "ol"; items: string[] } | null = null;
  let para: string[] = [];
  const flushPara = () => {
    if (para.length) out.push(<p key={`p${out.length}`} className="my-2 text-sm leading-6">{inline(para.join(" "))}</p>);
    para = [];
  };
  const flushList = () => {
    if (!list) return;
    const items = list.items.map((it, i) => <li key={i}>{inline(it)}</li>);
    out.push(
      list.kind === "ul" ? (
        <ul key={`l${out.length}`} className="my-2 list-disc space-y-1 pl-5 text-sm leading-6">
          {items}
        </ul>
      ) : (
        <ol key={`l${out.length}`} className="my-2 list-decimal space-y-1 pl-5 text-sm leading-6">
          {items}
        </ol>
      ),
    );
    list = null;
  };
  for (const raw of lines) {
    const line = raw.trimEnd();
    const h = line.match(/^(#{1,4})\s+(.*)$/);
    const ul = line.match(/^\s*[-*]\s+(.*)$/);
    const ol = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (h) {
      flushPara();
      flushList();
      const level = h[1].length;
      const cls = level === 1 ? "mt-8 text-2xl font-semibold tracking-tight" : level === 2 ? "mt-7 text-lg font-semibold" : "mt-5 text-sm font-semibold uppercase tracking-wide text-ink-3";
      out.push(
        <div key={`h${out.length}`} id={slug(h[2])} className={cls}>
          {inline(h[2])}
        </div>,
      );
    } else if (ul || ol) {
      flushPara();
      const kind = ul ? "ul" : "ol";
      if (!list || list.kind !== kind) {
        flushList();
        list = { kind, items: [] };
      }
      list.items.push((ul ?? ol)![1]);
    } else if (!line.trim()) {
      flushPara();
      flushList();
    } else {
      flushList();
      para.push(line.trim());
    }
  }
  flushPara();
  flushList();
  return <>{out}</>;
}

export function slug(s: string) {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

/** Bold, inline code and links. */
function inline(s: string): ReactNode[] {
  const parts: ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let k = 0;
  while ((m = re.exec(s))) {
    if (m.index > last) parts.push(s.slice(last, m.index));
    const t = m[0];
    if (t.startsWith("**")) parts.push(<strong key={k++}>{t.slice(2, -2)}</strong>);
    else if (t.startsWith("`")) parts.push(<code key={k++} className="rounded bg-paper px-1 text-[13px]">{t.slice(1, -1)}</code>);
    else {
      const lm = t.match(/^\[([^\]]+)\]\(([^)]+)\)$/)!;
      const href = lm[2];
      parts.push(
        /^https?:/.test(href) ? (
          <a key={k++} href={href} className="text-brand hover:underline" target="_blank" rel="noreferrer">
            {lm[1]}
          </a>
        ) : (
          <Link key={k++} href={href} className="text-brand hover:underline">
            {lm[1]}
          </Link>
        ),
      );
    }
    last = m.index + t.length;
  }
  if (last < s.length) parts.push(s.slice(last));
  return parts;
}
