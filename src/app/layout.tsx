import type { Metadata, Viewport } from "next";
import { Barlow_Condensed, Figtree, JetBrains_Mono } from "next/font/google";
import "./globals.css";

const figtree = Figtree({
  variable: "--font-figtree",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700", "800"],
});

const barlowCondensed = Barlow_Condensed({
  variable: "--font-barlow-condensed",
  subsets: ["latin"],
  weight: ["600", "700"],
});

const jetbrainsMono = JetBrains_Mono({
  variable: "--font-jetbrains-mono",
  subsets: ["latin"],
  weight: ["400", "500", "600"],
});

export const metadata: Metadata = {
  title: "VTC — Valorant Twitch Clipper",
  description:
    "Unified local Valorant Twitch live HUD indexer and post-match VOD clip scanner.",
  icons: {
    icon: "/icon.svg",
  },
  other: {
    "darkreader-lock": "1",
  },
};

export const viewport: Viewport = {
  colorScheme: "dark",
  themeColor: "#0c0f15",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${figtree.variable} ${barlowCondensed.variable} ${jetbrainsMono.variable} h-full antialiased dark`}
    >
      <body className="min-h-full bg-[#0c0f15] text-[#f1f3f8] font-sans selection:bg-[#9146ff]/35 selection:text-white">
        {children}
      </body>
    </html>
  );
}
