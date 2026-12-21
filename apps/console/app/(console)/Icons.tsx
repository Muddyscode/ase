/** Line icons for the rail, 16 px, stroke follows the text colour. No emoji anywhere. */
const base = {
  viewBox: "0 0 16 16",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.5,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  "aria-hidden": true,
} as const;

export const Icon = {
  overview: () => (
    <svg {...base}>
      <rect x="2" y="2" width="5" height="5" rx="1" />
      <rect x="9" y="2" width="5" height="5" rx="1" />
      <rect x="2" y="9" width="5" height="5" rx="1" />
      <rect x="9" y="9" width="5" height="5" rx="1" />
    </svg>
  ),
  requests: () => (
    <svg {...base}>
      <path d="M2.5 4.5h11M2.5 8h7M2.5 11.5h5" />
      <circle cx="12" cy="11.5" r="1.75" />
    </svg>
  ),
  people: () => (
    <svg {...base}>
      <circle cx="6" cy="5.5" r="2.25" />
      <path d="M2 13c.6-2.2 2.1-3.3 4-3.3s3.4 1.1 4 3.3" />
      <path d="M10.5 3.5a2 2 0 1 1 0 4M12 9.9c1 .5 1.7 1.5 2 3.1" />
    </svg>
  ),
  claude: () => (
    <svg {...base}>
      <path d="M8 2v3M8 11v3M2 8h3M11 8h3M3.8 3.8l2.1 2.1M10.1 10.1l2.1 2.1M3.8 12.2l2.1-2.1M10.1 5.9l2.1-2.1" />
    </svg>
  ),
  keys: () => (
    <svg {...base}>
      <circle cx="5.5" cy="10.5" r="2.75" />
      <path d="M7.5 8.5 13.5 2.5M11 5l1.75 1.75M12.5 3.5l1.25 1.25" />
    </svg>
  ),
  workspaces: () => (
    <svg {...base}>
      <path d="M2.5 13.5V5l5.5-2.5L13.5 5v8.5M6 13.5v-4h4v4" />
    </svg>
  ),
  payments: () => (
    <svg {...base}>
      <path d="M2.5 5.5h9.5l-2-2M13.5 10.5H4l2 2" />
    </svg>
  ),
  plans: () => (
    <svg {...base}>
      <rect x="2" y="3.5" width="12" height="9" rx="1.5" />
      <path d="M2 6.5h12M4.5 10h3" />
    </svg>
  ),
  activity: () => (
    <svg {...base}>
      <path d="M1.5 8h3l2-4.5 3 9 2-4.5h3" />
    </svg>
  ),
  signOut: () => (
    <svg {...base}>
      <path d="M6 2.5H3.5v11H6M10 5l3 3-3 3M13 8H6.5" />
    </svg>
  ),
};
