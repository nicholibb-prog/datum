import type { ReactNode } from "react";
import type { Metadata } from "next";
import { Cormorant_Garamond, Source_Sans_3 } from "next/font/google";

import { TooltipProvider } from "@/components/ui/tooltip";
import "./globals.css";

const display = Cormorant_Garamond({
  subsets: ["latin", "cyrillic"],
  weight: ["500", "600"],
  variable: "--font-display-face",
});

const body = Source_Sans_3({
  subsets: ["latin", "cyrillic"],
  weight: ["400", "600"],
  variable: "--font-body",
});

export const metadata: Metadata = {
  title: "Datum",
  description: "A personal desk of public geopolitical items on a geographic globe.",
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${display.variable} ${body.variable} dark h-full antialiased`}>
      <body className="min-h-full">
        {/* R05: first Tab stop. The rail is the desk's reading surface; the
            globe and masthead are optional context. It stays hidden until
            focused, then lands on <aside id="rail" tabIndex={-1}>. */}
        <a className="skip-link" href="#rail">
          Skip to the rail
        </a>
        <TooltipProvider>{children}</TooltipProvider>
      </body>
    </html>
  );
}
