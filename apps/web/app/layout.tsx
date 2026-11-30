import { colors } from "@ase/ui";
import type { ReactNode } from "react";

export const metadata = {
  title: "àṣẹ",
  description: "Give your agents the authority to spend. Keep the authority to say why.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body style={{ margin: 0, background: colors.adireIndigo, color: colors.bone }}>
        {children}
      </body>
    </html>
  );
}
