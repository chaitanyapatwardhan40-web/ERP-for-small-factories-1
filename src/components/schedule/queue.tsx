"use client";

import { useEffect, useOptimistic, useRef, useState, useTransition, type DragEvent } from "react";
import { useRouter } from "next/navigation";
import Link from "@/components/ui/link";
import { reorderQueueAction } from "@/modules/schedule/actions";

export type QueueItem = {
  opId: string;
  woId: string;
  number: string;
  /** Part and quantity: "CR-4415 × 100". */
  part: string;
  /** Who it is for: the customer, or "stock". */
  who: string;
  step: string;
  hours: string;
  /** The days it will run: "Mon, Dec 14" or "Mon, Dec 14 to Tue, Dec 15". */
  when: string;
  /** Why it is not at the work center yet. */
  note: string | null;
  running: boolean;
  /** Not released to the floor yet. */
  planned: boolean;
  due: string | null;
  daysLate: number;
};

/**
 * A work center's queue. Drag a row, or use its arrows, to change the order
 * the work center takes its steps in; the page comes back with every date
 * worked out again. A step that is running keeps the work center and does not
 * move.
 */
export function Queue({ centerId, name, items, canEdit }: { centerId: string; name: string; items: QueueItem[]; canEdit: boolean }) {
  const router = useRouter();
  const ids = items.map((i) => i.opId);
  // While a move is being saved the list shows it as dropped; then it shows what the schedule made of it.
  const [order, setOptimistic] = useOptimistic(ids);
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<{ id: string; after: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const moved = useRef<{ id: string; at: number } | null>(null);
  const byId = new Map(items.map((i) => [i.opId, i]));
  const shown = order.map((id) => byId.get(id)).filter((i): i is QueueItem => !!i);
  const movable = shown.filter((i) => !i.running).map((i) => i.opId);
  const key = ids.join(",");
  useEffect(() => {
    // Back from the server: if the step did not stay where it was put, say why.
    const m = moved.current;
    if (pending || !m) return;
    moved.current = null;
    const list = key ? key.split(",") : [];
    const row = items.find((i) => i.opId === m.id);
    if (row && list.indexOf(m.id) !== m.at) setHint(`${row.number} cannot run sooner here${row.note ? ` (${row.note})` : ""}. It keeps the place you gave it in line for when it arrives.`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending, key]);

  const save = (next: string[], id: string) => {
    const fixed = shown.filter((i) => i.running).map((i) => i.opId);
    setError(null);
    setHint(null);
    moved.current = { id, at: fixed.length + next.indexOf(id) };
    start(async () => {
      setOptimistic([...fixed, ...next]);
      const r = await reorderQueueAction(centerId, next);
      if (r.error) {
        moved.current = null;
        setError(r.error);
      }
      router.refresh();
    });
  };
  const place = (id: string, at: number) => {
    const from = movable.indexOf(id);
    if (from < 0) return;
    const next = movable.filter((x) => x !== id);
    next.splice(Math.max(0, Math.min(next.length, at)), 0, id);
    if (next.join() !== movable.join()) save(next, id);
  };
  const drop = (e: DragEvent, target: QueueItem) => {
    e.preventDefault();
    const id = dragging ?? e.dataTransfer.getData("text/plain");
    const after = over?.id === target.opId ? over.after : false;
    setDragging(null);
    setOver(null);
    if (!id || id === target.opId) return;
    const rest = movable.filter((x) => x !== id);
    // Dropped on the step that is running: first after it.
    place(id, target.running ? 0 : rest.indexOf(target.opId) + (after ? 1 : 0));
  };

  return (
    <div className={pending ? "opacity-60 transition-opacity" : "transition-opacity"} aria-busy={pending}>
      {error ? (
        <p role="alert" className="border-b border-bad/30 bg-bad-soft px-3 py-2 text-sm text-bad">
          {error}
        </p>
      ) : null}
      {hint ? (
        <p role="status" className="border-b border-line bg-paper px-3 py-2 text-xs text-ink-2" data-queue-hint>
          {hint}
        </p>
      ) : null}
      <ol className="divide-y divide-line" aria-label={`${name} queue`}>
        {shown.map((i, n) => {
          const at = movable.indexOf(i.opId);
          const drag = canEdit && !i.running && movable.length > 1;
          const mark = over?.id === i.opId && dragging && dragging !== i.opId ? (over.after ? "shadow-[inset_0_-2px_0_var(--color-brand)]" : "shadow-[inset_0_2px_0_var(--color-brand)]") : "";
          return (
            <li
              key={i.opId}
              data-op={i.opId}
              data-job={i.number}
              draggable={drag}
              onDragStart={(e) => {
                e.dataTransfer.setData("text/plain", i.opId);
                e.dataTransfer.effectAllowed = "move";
                setDragging(i.opId);
              }}
              onDragEnd={() => {
                setDragging(null);
                setOver(null);
              }}
              onDragOver={(e) => {
                if (!dragging) return;
                e.preventDefault();
                const box = e.currentTarget.getBoundingClientRect();
                const after = i.running || e.clientY > box.top + box.height / 2;
                if (over?.id !== i.opId || over.after !== after) setOver({ id: i.opId, after });
              }}
              onDrop={(e) => drop(e, i)}
              className={`flex items-start gap-2 px-3 py-2 text-sm ${mark} ${dragging === i.opId ? "opacity-40" : ""} ${drag ? "cursor-grab active:cursor-grabbing" : ""}`}
            >
              <span className="mt-0.5 w-5 shrink-0 text-right text-xs tabular-nums text-ink-3">{n + 1}</span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <Link href={`/work-orders/${i.woId}`} className="font-medium text-brand hover:underline" draggable={false}>
                    {i.number}
                  </Link>
                  <span className="text-ink-2">{i.part}</span>
                  {i.running ? <span className="rounded border border-good/20 bg-good-soft px-1.5 py-px text-[11px] font-medium text-good">running</span> : null}
                  {i.planned ? <span className="rounded border border-line bg-paper px-1.5 py-px text-[11px] font-medium text-ink-2">not released</span> : null}
                  {i.daysLate > 0 ? (
                    <span className="rounded border border-bad/20 bg-bad-soft px-1.5 py-px text-[11px] font-medium text-bad">
                      {i.daysLate} {i.daysLate === 1 ? "day" : "days"} late
                    </span>
                  ) : null}
                </div>
                <div className="text-ink-2">
                  {i.step} · {i.hours} h · <span className={i.daysLate > 0 ? "font-medium text-bad" : "font-medium text-ink"}>{i.when}</span>
                </div>
                <div className="text-xs text-ink-3">
                  {i.who}
                  {i.due ? ` · due ${i.due}` : ""}
                  {i.note ? ` · ${i.note}` : ""}
                </div>
              </div>
              {drag ? (
                <div className="flex shrink-0 items-center gap-0.5 text-ink-3">
                  <button type="button" title="First" aria-label={`Move ${i.number} first`} disabled={at === 0 || pending} onClick={() => place(i.opId, 0)} className="rounded px-1.5 py-1 hover:bg-paper hover:text-ink disabled:opacity-30">
                    ⤒
                  </button>
                  <button type="button" title="Up" aria-label={`Move ${i.number} up`} disabled={at === 0 || pending} onClick={() => place(i.opId, at - 1)} className="rounded px-1.5 py-1 hover:bg-paper hover:text-ink disabled:opacity-30">
                    ↑
                  </button>
                  <button type="button" title="Down" aria-label={`Move ${i.number} down`} disabled={at === movable.length - 1 || pending} onClick={() => place(i.opId, at + 1)} className="rounded px-1.5 py-1 hover:bg-paper hover:text-ink disabled:opacity-30">
                    ↓
                  </button>
                  <span aria-hidden className="select-none px-1 text-base leading-none" title="Drag to move">
                    ⠿
                  </span>
                </div>
              ) : null}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
