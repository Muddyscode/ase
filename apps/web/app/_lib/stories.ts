/**
 * Illustrative sandbox payments for the landing page's globe and use cases.
 * Every amount is bigint minor units (cents, kobo). None of this is real
 * money or a real customer: the page says so where it shows them.
 */
import type { LonLat } from "./globe";
import type { DemoCurrency } from "./money";

/** What happened to a payment, which also picks its colour on the globe. */
export type Outcome = "sealed" | "waited" | "blocked";

export interface Route {
  readonly to: LonLat;
  readonly place: string;
  readonly payee: string;
  readonly minor: bigint;
  readonly currency: DemoCurrency;
  readonly outcome: Outcome;
}

/** Payments leaving Lagos, in the order the globe sends them. */
export const ROUTES: readonly Route[] = [
  {
    to: { lon: -6.26, lat: 53.35 },
    place: "Dublin",
    payee: "Meta Ads",
    minor: 12_000n,
    currency: "USD",
    outcome: "waited",
  },
  {
    to: { lon: 8.52, lat: 12.0 },
    place: "Kano",
    payee: "Musa Grains",
    minor: 185_000_000n,
    currency: "NGN",
    outcome: "waited",
  },
  {
    to: { lon: -0.13, lat: 51.5 },
    place: "London",
    payee: "figma.com",
    minor: 4_500n,
    currency: "USD",
    outcome: "sealed",
  },
  {
    to: { lon: 55.27, lat: 25.2 },
    place: "Dubai",
    payee: "Gulf Cargo",
    minor: 38_000n,
    currency: "USD",
    outcome: "sealed",
  },
  {
    to: { lon: 7.49, lat: 9.06 },
    place: "Abuja",
    payee: "AEDC token",
    minor: 4_000_000n,
    currency: "NGN",
    outcome: "sealed",
  },
  {
    to: { lon: -74.0, lat: 40.71 },
    place: "New York",
    payee: "squarespace.com",
    minor: 2_300n,
    currency: "USD",
    outcome: "sealed",
  },
  {
    to: { lon: 114.06, lat: 22.54 },
    place: "Shenzhen",
    payee: "Alibaba supplier",
    minor: 124_000n,
    currency: "USD",
    outcome: "waited",
  },
  {
    to: { lon: 4.9, lat: 52.37 },
    place: "Amsterdam",
    payee: "booking.com",
    minor: 31_000n,
    currency: "USD",
    outcome: "sealed",
  },
  {
    to: { lon: 7.01, lat: 4.82 },
    place: "Port Harcourt",
    payee: "Diesel supply",
    minor: 62_000_000n,
    currency: "NGN",
    outcome: "sealed",
  },
  {
    to: { lon: 103.82, lat: 1.35 },
    place: "Unknown",
    payee: "coupons-deal.shop",
    minor: 1_500n,
    currency: "USD",
    outcome: "blocked",
  },
  {
    to: { lon: -122.42, lat: 37.77 },
    place: "San Francisco",
    payee: "openai.com",
    minor: 5_000n,
    currency: "USD",
    outcome: "sealed",
  },
  {
    to: { lon: -0.19, lat: 5.6 },
    place: "Accra",
    payee: "Kente Prints Ltd",
    minor: 42_000n,
    currency: "USD",
    outcome: "sealed",
  },
  {
    to: { lon: -122.33, lat: 47.61 },
    place: "Seattle",
    payee: "aws.amazon.com",
    minor: 14_000n,
    currency: "USD",
    outcome: "sealed",
  },
];

export interface UseCasePayment {
  readonly payee: string;
  readonly minor: bigint;
  readonly currency: DemoCurrency;
  readonly note: string;
  readonly outcome: Outcome;
}

export interface UseCase {
  readonly id: string;
  readonly who: string;
  readonly where: string;
  readonly agent: string;
  readonly line: string;
  readonly payments: readonly UseCasePayment[];
  /** Spent so far this month against the mandate's budget, in kobo. */
  readonly spentKobo: bigint;
  readonly budgetKobo: bigint;
}

export const USE_CASES: readonly UseCase[] = [
  {
    id: "saas",
    who: "A SaaS startup",
    where: "Yaba, Lagos",
    agent: "Ops agent",
    line: "Keeps every dollar tool paid at 2am, without an OTP on the founder's phone.",
    payments: [
      {
        payee: "openai.com",
        minor: 5_000n,
        currency: "USD",
        note: "Credits at 8%",
        outcome: "sealed",
      },
      {
        payee: "vercel.com",
        minor: 2_000n,
        currency: "USD",
        note: "Monthly plan",
        outcome: "sealed",
      },
      { payee: "github.com", minor: 400n, currency: "USD", note: "Seat added", outcome: "sealed" },
      { payee: "cursor.com", minor: 2_000n, currency: "USD", note: "New hire", outcome: "sealed" },
    ],
    spentKobo: 31_400_000n,
    budgetKobo: 60_000_000n,
  },
  {
    id: "store",
    who: "An online store",
    where: "Lekki, Lagos",
    agent: "Growth agent",
    line: "Buys ads while they work and pays the dispatch riders the moment they pick up.",
    payments: [
      {
        payee: "Meta Ads",
        minor: 12_000n,
        currency: "USD",
        note: "Asked you first",
        outcome: "waited",
      },
      {
        payee: "TikTok Ads",
        minor: 6_000n,
        currency: "USD",
        note: "Detty December",
        outcome: "sealed",
      },
      {
        payee: "GIG Logistics",
        minor: 1_850_000n,
        currency: "NGN",
        note: "12 parcels",
        outcome: "sealed",
      },
      {
        payee: "Rider: Tunde A.",
        minor: 350_000n,
        currency: "NGN",
        note: "Order 4822",
        outcome: "sealed",
      },
    ],
    spentKobo: 112_500_000n,
    budgetKobo: 150_000_000n,
  },
  {
    id: "restaurant",
    who: "A restaurant group",
    where: "Port Harcourt",
    agent: "Kitchen agent",
    line: "Keeps the power on and the cold room full, and asks before anything big.",
    payments: [
      {
        payee: "PHED prepaid",
        minor: 5_000_000n,
        currency: "NGN",
        note: "Meter at 20 units",
        outcome: "sealed",
      },
      {
        payee: "Diesel supply",
        minor: 62_000_000n,
        currency: "NGN",
        note: "Asked you first",
        outcome: "waited",
      },
      {
        payee: "Mile 3 Market",
        minor: 14_500_000n,
        currency: "NGN",
        note: "Peppers, tomatoes",
        outcome: "sealed",
      },
      {
        payee: "Unknown vendor",
        minor: 9_000_000n,
        currency: "NGN",
        note: "Not on the mandate",
        outcome: "blocked",
      },
    ],
    spentKobo: 210_000_000n,
    budgetKobo: 300_000_000n,
  },
  {
    id: "logistics",
    who: "A haulage company",
    where: "Kano to Lagos",
    agent: "Fleet agent",
    line: "Pays for fuel, tyres and drivers on the road, inside limits set for each truck.",
    payments: [
      {
        payee: "NNPC, Zaria",
        minor: 31_000_000n,
        currency: "NGN",
        note: "Truck KN-08, 400 L",
        outcome: "sealed",
      },
      {
        payee: "Driver: Sani B.",
        minor: 2_500_000n,
        currency: "NGN",
        note: "Trip allowance",
        outcome: "sealed",
      },
      {
        payee: "Tyre shop, Lokoja",
        minor: 18_000_000n,
        currency: "NGN",
        note: "Asked you first",
        outcome: "waited",
      },
      {
        payee: "Toll, Kaduna",
        minor: 50_000n,
        currency: "NGN",
        note: "Exact amount",
        outcome: "sealed",
      },
    ],
    spentKobo: 420_000_000n,
    budgetKobo: 700_000_000n,
  },
];
