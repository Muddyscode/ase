/** A page whose read failed: the API's own words, and a way to try again. */
export function Problem({ message }: { message: string }) {
  return (
    <p className="note error" role="alert">
      {message} <a href="">Reload</a>
    </p>
  );
}

export function Tabs<T extends string>({
  base,
  current,
  options,
}: {
  base: string;
  current: T;
  options: readonly { value: T; label: string }[];
}) {
  return (
    <nav className="tabs" aria-label="Filter">
      {options.map((o) => (
        <a
          key={o.value}
          href={`${base}?status=${o.value}`}
          aria-current={o.value === current ? "page" : undefined}
        >
          {o.label}
        </a>
      ))}
    </nav>
  );
}

export const pick = <T extends string>(raw: unknown, allowed: readonly T[], fallback: T): T =>
  typeof raw === "string" && (allowed as readonly string[]).includes(raw) ? (raw as T) : fallback;

/** A cursor from the address bar, if it looks like one; the API checks it again. */
export const cursor = (raw: unknown): string | undefined =>
  typeof raw === "string" && /^[\w-]{1,64}$/.test(raw) ? raw : undefined;
