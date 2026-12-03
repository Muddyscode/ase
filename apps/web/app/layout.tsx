import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";
import type { Viewport } from "next";
import type { ReactNode } from "react";
import { Seal } from "./_components/Seal";
import "./globals.css";

export const metadata = {
  title: "àṣẹ",
  description: "Give your agents the authority to spend. Keep the authority to say why.",
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: dark)", color: "#0D1230" },
    { media: "(prefers-color-scheme: light)", color: "#EEE7D8" },
  ],
};

/**
 * Runs before first paint. Picks the theme (saved choice, else the system
 * setting) and marks a repeat visit in this tab so the preloader shows once.
 * Inline on purpose: as an external file it would run after paint and flash.
 */
const BOOT = `(function(){var d=document.documentElement;try{var s=localStorage.getItem("ase-theme");d.dataset.theme=s==="light"||s==="dark"?s:matchMedia("(prefers-color-scheme: light)").matches?"light":"dark";if(sessionStorage.getItem("ase-seen")){d.dataset.seen="1"}else{sessionStorage.setItem("ase-seen","1")}}catch(e){d.dataset.theme=d.dataset.theme||"dark"}})();`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html
      lang="en"
      className={`${GeistSans.variable} ${GeistMono.variable}`}
      suppressHydrationWarning
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: BOOT }} />
      </head>
      <body>
        <div className="preloader" aria-hidden="true">
          <Seal closed={false} className="preloader-seal" />
        </div>
        {children}
      </body>
    </html>
  );
}
