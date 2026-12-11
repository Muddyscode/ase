"use client";

import type { InboxItem } from "@ase/contracts";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { SETTLE_MS } from "./DecisionPanel";
import { IntentCard } from "./IntentCard";

/**
 * The list. A card someone just decided stays on screen until its seal has
 * closed, even if a refresh (the poll, or another tab) already dropped it
 * from the server's list. Then it leaves and the page refreshes.
 */
export function Inbox({ items, nowMs }: { items: readonly InboxItem[]; nowMs: number }) {
  const router = useRouter();
  const [kept, setKept] = useState<readonly InboxItem[]>([]);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());

  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const t of pending) clearTimeout(t);
    };
  }, []);

  const onSettled = useCallback(
    (item: InboxItem) => {
      setKept((k) => [...k, item]);
      const t = setTimeout(() => {
        timers.current.delete(t);
        setKept((k) => k.filter((i) => i.id !== item.id));
        router.refresh();
      }, SETTLE_MS);
      timers.current.add(t);
    },
    [router],
  );

  const ids = new Set(items.map((i) => i.id));
  const shown = [...items, ...kept.filter((i) => !ids.has(i.id))].sort(
    (a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id),
  );

  if (shown.length === 0) {
    return (
      <p className="muted">
        When an agent asks for something its mandate cannot approve alone, it appears here.
      </p>
    );
  }
  return (
    <ul className="inbox">
      {shown.map((item) => (
        <IntentCard key={item.id} item={item} nowMs={nowMs} onSettled={onSettled} />
      ))}
    </ul>
  );
}
