import { GeistMono } from "geist/font/mono";
import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import type { ReactNode } from "react";
import { LAUNCHED } from "./_lib/launch";
import "./globals.css";

/** Inter for everything; Geist Mono for money and code (redesign decision 6). */
const inter = Inter({ subsets: ["latin", "latin-ext"], variable: "--font-inter", display: "swap" });

const TITLE = "Àṣẹ: your payments agent";
const DESCRIPTION =
  "Coding has agents. Now your payments do too. Àṣẹ pays the suppliers your restaurants rely on, inside the limits you set, and shows you why.";

export const metadata: Metadata = {
  title: { default: TITLE, template: "%s · àṣẹ" },
  description: DESCRIPTION,
  openGraph: { title: TITLE, description: DESCRIPTION, siteName: "Àṣẹ", type: "website" },
  twitter: { card: "summary_large_image" },
  ...(LAUNCHED ? {} : { robots: { index: false, follow: false } }),
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: dark)", color: "#0D1230" },
    { media: "(prefers-color-scheme: light)", color: "#EEE7D8" },
  ],
};

/**
 * Runs before first paint. Picks the theme (saved choice, else the system
 * setting) and marks a repeat visit so the preloader shows on the first visit only.
 * Inline on purpose: as an external file it would run after paint and flash.
 */
const BOOT = `(function(){var d=document.documentElement;try{var s=localStorage.getItem("ase-theme");d.dataset.theme=s==="light"||s==="dark"?s:matchMedia("(prefers-color-scheme: light)").matches?"light":"dark";if(localStorage.getItem("ase-seen")){d.dataset.seen="1"}else{localStorage.setItem("ase-seen","1")}}catch(e){d.dataset.theme=d.dataset.theme||"dark"}})();`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${inter.variable} ${GeistMono.variable}`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: BOOT }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
