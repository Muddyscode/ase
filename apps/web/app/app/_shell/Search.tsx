"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { ArrowIcon, SearchIcon } from "../../_components/Icons";
import { searchPayments } from "./actions";
import { searchMatches, type SearchItem } from "./format";
import { OPEN_PAUSE } from "./PauseControl";

/**
 * Screen 62: Ctrl K (or Cmd K) on every /app page. Pages and actions are
 * known here; payments are asked for once, the first time it opens, and
 * filtered in the browser (no search endpoint yet).
 */
export function Search({ fixed }: { fixed: readonly SearchItem[] }) {
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [payments, setPayments] = useState<SearchItem[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const open = useCallback(() => {
    setQuery("");
    setActive(0);
    dialog.current?.showModal();
    input.current?.focus();
    if (payments === null) {
      void searchPayments().then((r) => {
        if (r.ok) setPayments(r.value);
        else setProblem(r.message);
      });
    }
  }, [payments]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (dialog.current?.open === true) dialog.current.close();
        else open();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const results = useMemo(
    () => searchMatches(query, [...fixed, ...(payments ?? [])]),
    [query, fixed, payments],
  );

  function choose(item: SearchItem) {
    dialog.current?.close();
    if (item.action === "pause") window.dispatchEvent(new Event(OPEN_PAUSE));
    else if (item.href !== null) router.push(item.href);
  }

  function onInputKey(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => Math.min(a + 1, results.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === "Enter") {
      const item = results[active];
      if (item !== undefined) {
        e.preventDefault();
        choose(item);
      }
    }
  }

  let lastGroup = "";
  return (
    <>
      <button type="button" className="sh-search-button" onClick={open}>
        <SearchIcon />
        <span className="sh-search-label">Search</span>
        <kbd className="sh-kbd" aria-hidden="true">
          Ctrl K
        </kbd>
      </button>
      <dialog
        ref={dialog}
        className="sh-dialog sh-dialog--search"
        aria-label="Search"
        onClick={(e) => {
          if (e.target === dialog.current) dialog.current.close();
        }}
      >
        <div className="sh-search">
          <div className="sh-search-field">
            <SearchIcon />
            <input
              ref={input}
              type="search"
              role="combobox"
              aria-expanded="true"
              aria-controls={listId}
              aria-activedescendant={
                results[active] === undefined ? undefined : `${listId}-${results[active].id}`
              }
              aria-label="Search pages, actions and payments"
              placeholder="Search pages, actions and payments"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setActive(0);
              }}
              onKeyDown={onInputKey}
              autoComplete="off"
              spellCheck={false}
            />
            <kbd className="sh-kbd" aria-hidden="true">
              Esc
            </kbd>
          </div>
          <ul id={listId} role="listbox" className="sh-results" aria-label="Results">
            {results.map((item, i) => {
              const heading = item.group !== lastGroup ? item.group : null;
              lastGroup = item.group;
              return (
                <li key={`${item.group}-${item.id}`} role="presentation">
                  {heading !== null && (
                    <p className="sh-results-group" aria-hidden="true">
                      {heading}
                    </p>
                  )}
                  <div
                    id={`${listId}-${item.id}`}
                    role="option"
                    aria-selected={i === active}
                    className="sh-result"
                    style={{ animationDelay: `${Math.min(i, 8) * 24}ms` }}
                    onMouseMove={() => setActive(i)}
                    onClick={() => choose(item)}
                  >
                    <span className="sh-result-words">
                      <span>{item.title}</span>
                      {item.detail !== "" && <span className="muted">{item.detail}</span>}
                    </span>
                    <ArrowIcon className="sh-result-arrow" />
                  </div>
                </li>
              );
            })}
          </ul>
          {results.length === 0 && (
            <p className="sh-search-empty">
              {payments === null && query.trim() !== ""
                ? "Looking through your payments…"
                : `Nothing matches “${query.trim()}”.`}
            </p>
          )}
          {problem !== null && <p className="sh-problem">{problem}</p>}
        </div>
      </dialog>
    </>
  );
}
