/** Icons: SVG only, 1.5 px stroke (blueprint section 6). */
const common = {
  width: 20,
  height: 20,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.5,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  "aria-hidden": true,
  focusable: false,
} as const;

export function ArrowIcon({ className = "" }: { className?: string }) {
  return (
    <svg {...common} className={className}>
      <path d="M5 12h14M13 6l6 6-6 6" />
    </svg>
  );
}

export function SunIcon({ className = "" }: { className?: string }) {
  return (
    <svg {...common} className={className}>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
    </svg>
  );
}

export function MoonIcon({ className = "" }: { className?: string }) {
  return (
    <svg {...common} className={className}>
      <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" />
    </svg>
  );
}

export function CopyIcon({ className = "" }: { className?: string }) {
  return (
    <svg {...common} className={className}>
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M5 15V5a1 1 0 0 1 1-1h10" />
    </svg>
  );
}

export function CheckIcon({ className = "" }: { className?: string }) {
  return (
    <svg {...common} className={className}>
      <path d="M5 12.5l4.5 4.5L19 7.5" />
    </svg>
  );
}

export function CloseIcon({ className = "" }: { className?: string }) {
  return (
    <svg {...common} className={className}>
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  );
}

/** A card: the dollar rail. */
export function CardIcon({ className = "" }: { className?: string }) {
  return (
    <svg {...common} className={className}>
      <rect x="3" y="5.5" width="18" height="13" rx="2" />
      <path d="M3 10h18M7 15h3" />
    </svg>
  );
}

/** Two arrows: a bank transfer. */
export function TransferIcon({ className = "" }: { className?: string }) {
  return (
    <svg {...common} className={className}>
      <path d="M4 8h14l-3-3M20 16H6l3 3" />
    </svg>
  );
}

/** A bolt: a bill (power, data). */
export function BillIcon({ className = "" }: { className?: string }) {
  return (
    <svg {...common} className={className}>
      <path d="M13 3L5 13.5h6L10 21l8-10.5h-6L13 3z" />
    </svg>
  );
}

export function GitHubIcon({ className = "" }: { className?: string }) {
  return (
    <svg {...common} className={className}>
      <path d="M9 19c-4.3 1.4-4.3-2.5-6-3m12 5v-3.5c0-1 .1-1.4-.5-2 2.8-.3 5.5-1.4 5.5-6a4.6 4.6 0 0 0-1.3-3.2 4.2 4.2 0 0 0-.1-3.2s-1.1-.3-3.5 1.3a12.3 12.3 0 0 0-6.2 0C6.5 2.8 5.4 3.1 5.4 3.1a4.2 4.2 0 0 0-.1 3.2A4.6 4.6 0 0 0 4 9.5c0 4.6 2.7 5.7 5.5 6-.6.6-.6 1.2-.5 2V21" />
    </svg>
  );
}

export function BellIcon({ className = "" }: { className?: string }) {
  return (
    <svg {...common} className={className}>
      <path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15L6 16Z" />
      <path d="M10 20.5a2.2 2.2 0 0 0 4 0" />
    </svg>
  );
}

/** Two arrows chasing each other: a payment that repeats. */
export function RepeatIcon({ className = "" }: { className?: string }) {
  return (
    <svg {...common} className={className}>
      <path d="M5 11a7 7 0 0 1 12-4.9L19 8" />
      <path d="M19 4v4h-4" />
      <path d="M19 13a7 7 0 0 1-12 4.9L5 16" />
      <path d="M5 20v-4h4" />
    </svg>
  );
}

export function SearchIcon({ className = "" }: { className?: string }) {
  return (
    <svg {...common} className={className}>
      <circle cx="11" cy="11" r="6.5" />
      <path d="m16 16 4.5 4.5" />
    </svg>
  );
}

export function PauseIcon({ className = "" }: { className?: string }) {
  return (
    <svg {...common} className={className}>
      <path d="M9 6v12M15 6v12" />
    </svg>
  );
}

export function PlayIcon({ className = "" }: { className?: string }) {
  return (
    <svg {...common} className={className}>
      <path d="M8 5.5v13l10.5-6.5L8 5.5Z" />
    </svg>
  );
}

export function PlusIcon({ className = "" }: { className?: string }) {
  return (
    <svg {...common} className={className}>
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

export function PeopleIcon({ className = "" }: { className?: string }) {
  return (
    <svg {...common} className={className}>
      <circle cx="9" cy="8" r="3.5" />
      <path d="M2.5 19.5a6.5 6.5 0 0 1 13 0" />
      <path d="M16 4.6a3.5 3.5 0 0 1 0 6.8M18.5 14.2a6.5 6.5 0 0 1 3 5.3" />
    </svg>
  );
}

export function BankIcon({ className = "" }: { className?: string }) {
  return (
    <svg {...common} className={className}>
      <path d="M3 9.5 12 4l9 5.5M4.5 10v8M9.5 10v8M14.5 10v8M19.5 10v8M3 20.5h18" />
    </svg>
  );
}

/** An agent: a small rounded head with two eyes and an antenna. */
export function AgentIcon({ className = "" }: { className?: string }) {
  return (
    <svg {...common} className={className}>
      <rect x="4.5" y="8" width="15" height="11" rx="3.5" />
      <path d="M12 8V4.5M9.5 13h.01M14.5 13h.01" />
      <circle cx="12" cy="3.5" r="1" />
    </svg>
  );
}

/** A slider pair, for settings. */
export function SettingsIcon({ className = "" }: { className?: string }) {
  return (
    <svg {...common} className={className}>
      <path d="M4 7h9M17 7h3M4 17h3M11 17h9" />
      <circle cx="15" cy="7" r="2" />
      <circle cx="9" cy="17" r="2" />
    </svg>
  );
}

/** A receipt with a folded corner, for invoices. */
export function InvoiceIcon({ className = "" }: { className?: string }) {
  return (
    <svg {...common} className={className}>
      <path d="M7 3.5h7.5L19 8v12.5H7z" />
      <path d="M14.5 3.5V8H19M10 12h6M10 15.5h6" />
    </svg>
  );
}

export function PrintIcon({ className = "" }: { className?: string }) {
  return (
    <svg {...common} className={className}>
      <path d="M7 9V3.5h10V9" />
      <path d="M7 17H4.5V9h15v8H17" />
      <path d="M7 14h10v6.5H7z" />
    </svg>
  );
}

/** A key: a round bow and a short bit with two teeth. */
export function KeyIcon({ className = "" }: { className?: string }) {
  return (
    <svg {...common} className={className}>
      <circle cx="8" cy="12" r="4" />
      <path d="M12 12h9M17.5 12v3M20.5 12v2.5" />
    </svg>
  );
}

/** A webhook: three linked nodes, the way a call goes out and comes back. */
export function WebhookIcon({ className = "" }: { className?: string }) {
  return (
    <svg {...common} className={className}>
      <circle cx="12" cy="6" r="2.5" />
      <circle cx="5.5" cy="17.5" r="2.5" />
      <circle cx="18.5" cy="17.5" r="2.5" />
      <path d="M10.8 8.2 6.7 15.3M13.2 8.2l4.1 7.1M8 17.5h8" />
    </svg>
  );
}
