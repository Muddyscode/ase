/**
 * Illustrative data for the landing page. Every amount is bigint minor units;
 * every dollar charge shows the naira it cost at one demo rate.
 */
import type { DemoCurrency } from "./money";

/** Demo rate: ₦1,538.40 per US dollar, held as kobo per dollar. */
export const DEMO_RATE = 153_840n;

/** Why a Naira card declined: the reasons Nigerian businesses actually hit. */
export interface Decline {
  readonly time: string;
  readonly merchant: string;
  readonly cents: bigint;
  readonly reason: string;
}

export const NIGHT_OF_DECLINES: readonly Decline[] = [
  { time: "01:40", merchant: "openai.com", cents: 5000n, reason: "OTP sent to a sleeping phone" },
  { time: "01:44", merchant: "Meta Ads", cents: 10000n, reason: "Daily FX limit reached" },
  { time: "01:52", merchant: "cursor.com", cents: 2000n, reason: "Nigerian card not accepted" },
  { time: "02:07", merchant: "namecheap.com", cents: 1458n, reason: "Renewal failed silently" },
  { time: "02:15", merchant: "aws.amazon.com", cents: 14000n, reason: "Bank fraud lock" },
  { time: "02:31", merchant: "elevenlabs.io", cents: 500n, reason: "Billing address mismatch" },
  { time: "02:46", merchant: "vercel.com", cents: 2000n, reason: "3D Secure timed out" },
  { time: "03:02", merchant: "huggingface.co", cents: 900n, reason: "Billing address mismatch" },
  { time: "03:20", merchant: "Google Ads", cents: 5000n, reason: "Monthly FX cap reached" },
  { time: "03:38", merchant: "railway.app", cents: 500n, reason: "Nigerian card not accepted" },
  {
    time: "03:55",
    merchant: "anthropic.com",
    cents: 3000n,
    reason: "OTP sent to a sleeping phone",
  },
  { time: "04:12", merchant: "github.com", cents: 400n, reason: "Bank fraud lock" },
];

/** How the money moved. */
export type Rail = "card" | "transfer" | "bill";

export interface DemoReceipt {
  readonly id: string;
  readonly time: string;
  readonly agent: string;
  readonly payee: string;
  /** Where the payee is. */
  readonly place: string;
  readonly rail: Rail;
  readonly minor: bigint;
  readonly currency: DemoCurrency;
  /** What the agent was doing. */
  readonly task: string;
  /** The mandate rule that allowed (or blocked) it. */
  readonly rule: string;
  readonly outcome: "sealed" | "blocked";
  /** Who decided: the mandate, a person, or the block. */
  readonly decision: string;
  /** How it was paid, including any failover. */
  readonly route: string;
  readonly seal: string;
}

export const RECEIPTS: readonly DemoReceipt[] = [
  {
    id: "rcp_0412",
    time: "02:14",
    agent: "Ops agent",
    payee: "openai.com",
    place: "San Francisco",
    rail: "card",
    minor: 5000n,
    currency: "USD",
    task: "API credits fell to 8% before the night batch. Topped up so the support bot keeps answering.",
    rule: "Cloud and AI tools, up to ₦600,000 a month",
    outcome: "sealed",
    decision: "Approved by the mandate. 8 of 8 checks passed.",
    route: "Single-use dollar card, locked to openai.com and $50. No OTP needed.",
    seal: "9f2c 1a07 77be 41ab",
  },
  {
    id: "rcp_0413",
    time: "03:02",
    agent: "Growth agent",
    payee: "Meta Ads",
    place: "Dublin",
    rail: "card",
    minor: 12000n,
    currency: "USD",
    task: "The Black Friday campaign hit its $100 billing threshold at midnight.",
    rule: "Ad platforms, up to ₦1,500,000 a month. Ask above ₦150,000",
    outcome: "sealed",
    decision: "Above ₦150,000, so it waited for you. Approved at 07:41.",
    route: "Ad card locked to Meta, capped for the month.",
    seal: "3b80 c6d2 0e19 5f44",
  },
  {
    id: "rcp_0414",
    time: "04:30",
    agent: "Ops agent",
    payee: "namecheap.com",
    place: "Phoenix",
    rail: "card",
    minor: 1458n,
    currency: "USD",
    task: "The company domain was due to lapse at 06:00. Email would have stopped with it.",
    rule: "Cloud and AI tools, up to ₦600,000 a month",
    outcome: "sealed",
    decision: "Approved by the mandate. 8 of 8 checks passed.",
    route: "The first issuer timed out. Paid through the second; the agent never noticed.",
    seal: "a41d 92f0 6c3e 0b17",
  },
  {
    id: "rcp_0415",
    time: "09:15",
    agent: "Support agent",
    payee: "Termii",
    place: "Lagos",
    rail: "transfer",
    minor: 5_000_000n,
    currency: "NGN",
    task: "SMS balance at ₦3,200. Customer OTPs would have stopped before noon.",
    rule: "Messaging top-ups, up to ₦200,000 a month",
    outcome: "sealed",
    decision: "Approved by the mandate. 8 of 8 checks passed.",
    route: "Bank transfer to Termii's verified account. Account name matched.",
    seal: "5e77 0d2a b914 c3f8",
  },
  {
    id: "rcp_0416",
    time: "11:40",
    agent: "Dispatch agent",
    payee: "Rider: Emeka O.",
    place: "Lekki",
    rail: "transfer",
    minor: 350_000n,
    currency: "NGN",
    task: "Order 4821 picked up in Lekki Phase 1, 6.2 km. Paid on pickup, not at month end.",
    rule: "Verified riders, up to ₦5,000 a trip",
    outcome: "sealed",
    decision: "Approved by the mandate. Rider is on the allow list.",
    route: "Bank transfer to the rider's saved account.",
    seal: "c09e 4471 2ad6 8e30",
  },
  {
    id: "rcp_0417",
    time: "13:05",
    agent: "Facilities agent",
    payee: "IKEDC prepaid",
    place: "Ikeja",
    rail: "bill",
    minor: 4_000_000n,
    currency: "NGN",
    task: "The office meter was down to 18 units. The lights would have gone at 4pm.",
    rule: "Power and internet, up to ₦300,000 a month",
    outcome: "sealed",
    decision: "Approved by the mandate. 8 of 8 checks passed.",
    route: "Bill payment. Token sent to the office manager.",
    seal: "7d15 e8a3 3f60 9b2c",
  },
  {
    id: "rcp_0418",
    time: "15:22",
    agent: "Growth agent",
    payee: "coupons-deal.shop",
    place: "Unknown",
    rail: "card",
    minor: 1500n,
    currency: "USD",
    task: "Buy a coupon list for the newsletter.",
    rule: "Ad platforms only",
    outcome: "blocked",
    decision: "Blocked. The merchant is not on the mandate. No card was issued.",
    route: "Nothing moved.",
    seal: "e2b4 6a19 d07c 5531",
  },
  {
    id: "rcp_0419",
    time: "07:41",
    agent: "Supply agent",
    payee: "Musa Grains Ltd",
    place: "Kano",
    rail: "transfer",
    minor: 185_000_000n,
    currency: "NGN",
    task: "40 bags of rice, 50 kg each, for the Christmas week menu across three branches.",
    rule: "Food suppliers on the list. Ask above ₦1,000,000",
    outcome: "sealed",
    decision: "Above ₦1,000,000, so it waited for you. Approved at 07:41.",
    route: "Bank transfer. The account name, MUSA GRAINS LTD, matched the invoice.",
    seal: "4be1 90c2 7f3a d615",
  },
  {
    id: "rcp_0420",
    time: "21:10",
    agent: "Facilities agent",
    payee: "AEDC prepaid",
    place: "Abuja",
    rail: "bill",
    minor: 4_000_000n,
    currency: "NGN",
    task: "The Wuse branch meter fell to 12 units on Sunday night. The cold room runs on it.",
    rule: "Power and internet, up to ₦300,000 a month",
    outcome: "sealed",
    decision: "Approved by the mandate. 8 of 8 checks passed.",
    route: "Bill payment. Token sent by SMS to the branch manager.",
    seal: "18af 3c90 e2d7 6b41",
  },
  {
    id: "rcp_0421",
    time: "10:12",
    agent: "Sourcing agent",
    payee: "Alibaba supplier",
    place: "Shenzhen",
    rail: "card",
    minor: 124_000n,
    currency: "USD",
    task: "Deposit on 5,000 branded takeaway packs. They ship in 21 days, in time for January.",
    rule: "Packaging suppliers, up to $2,000 a month. Ask above $500",
    outcome: "sealed",
    decision: "Above $500, so it waited for you. Approved at 10:12.",
    route: "Single-use dollar card, locked to that supplier's store and $1,240.",
    seal: "b752 0e4c 91fa 2d38",
  },
  {
    id: "rcp_0422",
    time: "18:05",
    agent: "Kitchen agent",
    payee: "Diesel supply",
    place: "Port Harcourt",
    rail: "transfer",
    minor: 62_000_000n,
    currency: "NGN",
    task: "The generator tank was at 15% before a weekend of three wedding caterings.",
    rule: "Fuel, up to ₦1,500,000 a month. Ask above ₦500,000",
    outcome: "sealed",
    decision: "Above ₦500,000, so it waited for you. Approved at 18:05.",
    route: "Bank transfer to the supplier's verified account. Account name matched.",
    seal: "6c3d a815 47e0 f92b",
  },
  {
    id: "rcp_0423",
    time: "14:37",
    agent: "Ops agent",
    payee: "MTN data",
    place: "Lagos",
    rail: "bill",
    minor: 2_500_000n,
    currency: "NGN",
    task: "The shop router ran out of data mid-afternoon. The card terminal at the till needs it.",
    rule: "Power and internet, up to ₦300,000 a month",
    outcome: "sealed",
    decision: "Approved by the mandate. 8 of 8 checks passed.",
    route: "Bill payment. 40 GB added to the router's line.",
    seal: "d40e 7b62 1c9a 85f3",
  },
];

/** The sentence builder: each slot cycles through its options. */
export interface Slot {
  readonly key: "agent" | "limit" | "period" | "scope" | "ask";
  readonly label: string;
  readonly options: readonly string[];
}

export const MANDATE_SLOTS: readonly Slot[] = [
  { key: "agent", label: "Agent", options: ["Ops agent", "Growth agent", "Dispatch agent"] },
  { key: "limit", label: "Budget", options: ["₦600,000", "₦1,500,000", "₦250,000"] },
  { key: "period", label: "Period", options: ["month", "week", "day"] },
  {
    key: "scope",
    label: "Where",
    options: ["cloud and AI tools", "ad platforms", "verified riders"],
  },
  { key: "ask", label: "Ask above", options: ["₦150,000", "₦50,000", "₦20,000"] },
];
