/**
 * Illustrative sandbox payments for the marketing site: the globe, the night
 * timeline, the scenario player and the "Built for" chooser. Every amount is
 * bigint minor units (kobo, cents). None of this is real money or a real
 * customer, and the pages say so where they show it. Dollar vendors are
 * sandbox demos only. A rule or reason shown here must be one a mandate can
 * really express (packages/domain/src/policy), so a visitor finds what they saw.
 */
import type { LonLat } from "./globe";
import type { DemoCurrency } from "./money";

/** What happened to a payment, which also picks its colour and glyph. */
export type Outcome = "sealed" | "waited" | "blocked";

export const OUTCOME_LABEL: Record<Outcome, string> = {
  sealed: "Paid",
  waited: "Approved by you",
  blocked: "Blocked",
};

const LAGOS: LonLat = { lon: 3.38, lat: 6.52 };
const ABUJA: LonLat = { lon: 7.49, lat: 9.06 };
const PH: LonLat = { lon: 7.01, lat: 4.82 };
const KANO: LonLat = { lon: 8.52, lat: 12.0 };
const IBADAN: LonLat = { lon: 3.9, lat: 7.38 };
const ORE: LonLat = { lon: 4.87, lat: 6.75 };
const ENUGU: LonLat = { lon: 7.5, lat: 6.45 };

export interface Route {
  readonly from: LonLat;
  readonly fromPlace: string;
  readonly to: LonLat;
  readonly place: string;
  readonly payee: string;
  readonly minor: bigint;
  readonly currency: DemoCurrency;
  readonly outcome: Outcome;
}

/** Payments moving place to place, in the order the globe sends them. */
export const ROUTES: readonly Route[] = [
  {
    from: LAGOS,
    fromPlace: "Lagos",
    to: KANO,
    place: "Kano",
    payee: "Dangote depot, diesel",
    minor: 63_000_000n,
    currency: "NGN",
    outcome: "waited",
  },
  {
    from: ABUJA,
    fromPlace: "Abuja",
    to: PH,
    place: "Port Harcourt",
    payee: "PHED prepaid",
    minor: 5_000_000n,
    currency: "NGN",
    outcome: "sealed",
  },
  {
    from: LAGOS,
    fromPlace: "Lagos",
    to: { lon: -77.04, lat: 38.9 },
    place: "Virginia",
    payee: "AWS (sandbox demo)",
    minor: 18_000n,
    currency: "USD",
    outcome: "waited",
  },
  {
    from: LAGOS,
    fromPlace: "Lagos",
    to: IBADAN,
    place: "Ibadan",
    payee: "Lagos-Ibadan toll",
    minor: 200_000n,
    currency: "NGN",
    outcome: "sealed",
  },
  {
    from: PH,
    fromPlace: "Port Harcourt",
    to: ABUJA,
    place: "Abuja",
    payee: "Wuse market, produce",
    minor: 14_500_000n,
    currency: "NGN",
    outcome: "sealed",
  },
  {
    from: LAGOS,
    fromPlace: "Lagos",
    to: { lon: -122.42, lat: 37.77 },
    place: "San Francisco",
    payee: "Vercel (sandbox demo)",
    minor: 2_000n,
    currency: "USD",
    outcome: "sealed",
  },
  {
    from: KANO,
    fromPlace: "Kano",
    to: ORE,
    place: "Ore",
    payee: "Fuel stop, not a saved payee",
    minor: 31_000_000n,
    currency: "NGN",
    outcome: "blocked",
  },
  {
    from: LAGOS,
    fromPlace: "Lagos",
    to: ENUGU,
    place: "Enugu",
    payee: "Rider payout, Chidi O.",
    minor: 450_000n,
    currency: "NGN",
    outcome: "sealed",
  },
  {
    from: ABUJA,
    fromPlace: "Abuja",
    to: { lon: 2.35, lat: 48.86 },
    place: "Paris",
    payee: "Canva upgrade (sandbox demo)",
    minor: 12_000n,
    currency: "USD",
    outcome: "blocked",
  },
  {
    from: LAGOS,
    fromPlace: "Lagos",
    to: KANO,
    place: "Kano",
    payee: "Ladipo brake parts",
    minor: 42_000_000n,
    currency: "NGN",
    outcome: "waited",
  },
];

/** One payment in a scene. `at` is the time on the night it happens. */
export interface ScenePayment {
  readonly at: string;
  readonly payee: string;
  readonly minor: bigint;
  readonly currency: DemoCurrency;
  readonly note: string;
  readonly outcome: Outcome;
}

export interface Scenario {
  readonly id: string;
  readonly who: string;
  readonly where: string;
  readonly agent: string;
  readonly line: string;
  /** The mandate's monthly budget, in kobo. */
  readonly budgetKobo: bigint;
  readonly payments: readonly ScenePayment[];
  /** The line under the player, in the business owner's own numbers. */
  readonly summary: string;
}

export const SCENARIOS: readonly Scenario[] = [
  {
    id: "restaurant",
    who: "A restaurant group",
    where: "Port Harcourt and Abuja",
    agent: "Ops agent",
    line: "Pays the regular suppliers, keeps the power on at each branch, and asks before anything big.",
    budgetKobo: 250_000_000n,
    payments: [
      {
        at: "9:12 pm",
        payee: "PHED prepaid, GRA branch",
        minor: 5_000_000n,
        currency: "NGN",
        note: "Meter at 20 units",
        outcome: "sealed",
      },
      {
        at: "11:40 pm",
        payee: "Diesel, 500 litres",
        minor: 60_000_000n,
        currency: "NGN",
        note: "Over ₦500,000, so it asked you",
        outcome: "waited",
      },
      {
        at: "2:41 am",
        payee: "Diesel, 750 litres",
        minor: 90_000_000n,
        currency: "NGN",
        note: "Over your ₦700,000 cap for one payment",
        outcome: "blocked",
      },
      {
        at: "5:30 am",
        payee: "Mile 3 market",
        minor: 14_500_000n,
        currency: "NGN",
        note: "Peppers, tomatoes, onions",
        outcome: "sealed",
      },
    ],
    summary: "Ops agent tonight: ₦195,000 paid on its own, ₦600,000 approved by you, 1 blocked.",
  },
  {
    id: "saas",
    who: "A SaaS startup",
    where: "Yaba, Lagos",
    agent: "Infra agent",
    line: "Keeps every tool the product runs on paid, and stops a surprise bill before it lands.",
    budgetKobo: 120_000_000n,
    payments: [
      {
        at: "12:05 am",
        payee: "Supabase and Pxxl",
        minor: 7_200_000n,
        currency: "NGN",
        note: "Monthly plans",
        outcome: "sealed",
      },
      {
        at: "12:06 am",
        payee: "Vercel domain renewal",
        minor: 2_000n,
        currency: "USD",
        note: "Sandbox demo",
        outcome: "sealed",
      },
      {
        at: "1:20 am",
        payee: "Cencori AI credits",
        minor: 4_500_000n,
        currency: "NGN",
        note: "Top-up at 10% left",
        outcome: "sealed",
      },
      {
        at: "3:02 am",
        payee: "AWS bill",
        minor: 54_000n,
        currency: "USD",
        note: "Three times usual, so it asked you (sandbox demo)",
        outcome: "waited",
      },
      {
        at: "3:15 am",
        payee: "Canva team upgrade",
        minor: 12_000n,
        currency: "USD",
        note: "Not on this agent's list (sandbox demo)",
        outcome: "blocked",
      },
      {
        at: "9:00 am",
        payee: "Figma seat, new hire",
        minor: 1_500n,
        currency: "USD",
        note: "Sandbox demo",
        outcome: "sealed",
      },
    ],
    summary:
      "Infra agent tonight: ₦117,000 and $35 in sandbox demos paid on its own, 1 approved by you, 1 blocked.",
  },
  {
    id: "store",
    who: "An online store",
    where: "Ikeja, Lagos",
    agent: "Growth agent",
    line: "Pays the riders the moment they deliver and keeps the ads running inside the budget you set.",
    budgetKobo: 90_000_000n,
    payments: [
      {
        at: "8:40 pm",
        payee: "Rider payouts, 14 drops",
        minor: 6_300_000n,
        currency: "NGN",
        note: "Riders on the approved list",
        outcome: "sealed",
      },
      {
        at: "10:10 pm",
        payee: "Trade Fair packaging",
        minor: 8_500_000n,
        currency: "NGN",
        note: "Boxes and tape",
        outcome: "sealed",
      },
      {
        at: "1:55 am",
        payee: "Ads top-up",
        minor: 15_000_000n,
        currency: "NGN",
        note: "Over ₦100,000, so it asked you",
        outcome: "waited",
      },
      {
        at: "2:30 am",
        payee: "Payout to a new account",
        minor: 4_000_000n,
        currency: "NGN",
        note: "Not on the rider list",
        outcome: "blocked",
      },
    ],
    summary: "Growth agent tonight: ₦148,000 paid on its own, ₦150,000 approved by you, 1 blocked.",
  },
  {
    id: "haulage",
    who: "A haulage company",
    where: "Lagos to Kano",
    agent: "Fleet agent",
    line: "Pays for diesel, tolls and repairs on the road, inside the limits you set.",
    budgetKobo: 400_000_000n,
    payments: [
      {
        at: "10:30 pm",
        payee: "Diesel at Ore, truck LG-14",
        minor: 30_000_000n,
        currency: "NGN",
        note: "250 litres",
        outcome: "sealed",
      },
      {
        at: "11:05 pm",
        payee: "Lagos-Ibadan toll",
        minor: 200_000n,
        currency: "NGN",
        note: "Exact amount",
        outcome: "sealed",
      },
      {
        at: "11:45 pm",
        payee: "Diesel, roadside seller",
        minor: 30_000_000n,
        currency: "NGN",
        note: "Not one of your saved payees",
        outcome: "blocked",
      },
      {
        at: "6:20 am",
        payee: "Ladipo brake repairs",
        minor: 42_000_000n,
        currency: "NGN",
        note: "Over ₦300,000, so it asked you",
        outcome: "waited",
      },
    ],
    summary:
      "Fleet agent this trip: ₦302,000 paid on its own, ₦420,000 approved by you, 1 blocked.",
  },
];

/** The same night, twice: once with a card and a phone, once with Àṣẹ. */
export interface NightEvent {
  readonly at: string;
  /** Position along the night, 0 at 9 pm and 1 at 7 am. */
  readonly t: number;
  readonly title: string;
  readonly outcome: Outcome;
}

export const NIGHT_WITHOUT: readonly NightEvent[] = [
  { at: "9:12 pm", t: 0.02, title: "PHED meter runs low. Nobody tops it up.", outcome: "waited" },
  {
    at: "11:40 pm",
    t: 0.27,
    title: "Diesel supplier calls. The owner is asleep.",
    outcome: "waited",
  },
  {
    at: "2:14 am",
    t: 0.52,
    title: "Power goes. The cold room warms for five hours.",
    outcome: "blocked",
  },
  {
    at: "6:50 am",
    t: 0.98,
    title: "The owner wakes to the losses and twelve missed calls.",
    outcome: "blocked",
  },
];

export const NIGHT_WITH: readonly NightEvent[] = [
  { at: "9:12 pm", t: 0.02, title: "PHED topped up inside the mandate.", outcome: "sealed" },
  {
    at: "11:40 pm",
    t: 0.27,
    title: "Diesel order over the line. One tap on the phone.",
    outcome: "waited",
  },
  {
    at: "2:14 am",
    t: 0.52,
    title: "A diesel order over the payment cap is stopped.",
    outcome: "blocked",
  },
  {
    at: "6:50 am",
    t: 0.98,
    title: "The owner wakes to paid bills and sealed receipts.",
    outcome: "sealed",
  },
];

/** The "Built for" chooser: pick a business and what it pays for, see the mandate. */
export interface BuiltForBusiness {
  readonly id: string;
  readonly label: string;
  readonly spends: readonly BuiltForSpend[];
}

export interface BuiltForSpend {
  readonly id: string;
  readonly label: string;
  readonly monthlyKobo: bigint;
  readonly askAboveKobo: bigint;
  readonly vendors: readonly string[];
  readonly rule: string;
}

export const BUILT_FOR: readonly BuiltForBusiness[] = [
  {
    id: "restaurant",
    label: "Restaurant",
    spends: [
      {
        id: "power",
        label: "Power and diesel",
        monthlyKobo: 150_000_000n,
        askAboveKobo: 50_000_000n,
        vendors: ["PHED", "AEDC", "Diesel supplier"],
        rule: "Never more than ₦700,000 in one payment",
      },
      {
        id: "market",
        label: "Market runs",
        monthlyKobo: 80_000_000n,
        askAboveKobo: 20_000_000n,
        vendors: ["Mile 3 market", "Wuse market"],
        rule: "Pays between 4 am and 9 am only",
      },
    ],
  },
  {
    id: "saas",
    label: "SaaS startup",
    spends: [
      {
        id: "infra",
        label: "Hosting and data",
        monthlyKobo: 80_000_000n,
        askAboveKobo: 15_000_000n,
        vendors: ["Supabase", "Pxxl", "Vercel"],
        rule: "Asks when a bill is far above the usual",
      },
      {
        id: "seats",
        label: "Team tools",
        monthlyKobo: 30_000_000n,
        askAboveKobo: 5_000_000n,
        vendors: ["Figma", "Cencori"],
        rule: "Pays only the tools on your list",
      },
    ],
  },
  {
    id: "store",
    label: "Online store",
    spends: [
      {
        id: "riders",
        label: "Rider payouts",
        monthlyKobo: 60_000_000n,
        askAboveKobo: 1_000_000n,
        vendors: ["Approved riders only"],
        rule: "Never pays an account off the rider list",
      },
      {
        id: "ads",
        label: "Ads and packaging",
        monthlyKobo: 40_000_000n,
        askAboveKobo: 10_000_000n,
        vendors: ["Ads account", "Trade Fair suppliers"],
        rule: "Asks before the first payment to a new supplier",
      },
    ],
  },
  {
    id: "haulage",
    label: "Haulage",
    spends: [
      {
        id: "fuel",
        label: "Fuel and tolls",
        monthlyKobo: 300_000_000n,
        askAboveKobo: 35_000_000n,
        vendors: ["Fuel stations on route", "Toll gates"],
        rule: "Asks if the same payment comes twice in 10 minutes",
      },
      {
        id: "repairs",
        label: "Repairs",
        monthlyKobo: 100_000_000n,
        askAboveKobo: 30_000_000n,
        vendors: ["Ladipo market", "Approved mechanics"],
        rule: "Asks before the first payment to a new mechanic",
      },
    ],
  },
];
