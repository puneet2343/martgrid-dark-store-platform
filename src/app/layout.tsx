import type { Metadata } from "next";
import { Inter } from "next/font/google";
import Link from "next/link";
import { Heartbeat } from "@/components/heartbeat";
import { Nav } from "@/components/nav";
import "./globals.css";

const inter = Inter({ variable: "--font-inter", subsets: ["latin"] });

export const metadata: Metadata = {
  title: { default: "MartGrid: a dark-store network platform", template: "%s · MartGrid" },
  description:
    "Backend case study built for talabat's DMarts Network Management team: order allocation, an inventory ledger with reservations, replenishment and a transactional outbox. Simulated UAE data.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${inter.variable} h-full`}>
      <body className="flex min-h-full flex-col">
        <header className="sticky top-0 z-[1000] border-b border-line bg-white/80 backdrop-blur-xl">
          <div className="relative mx-auto flex max-w-7xl items-center gap-4 px-4 py-3 sm:px-6">
            <Link href="/" className="flex shrink-0 items-center gap-2 font-semibold tracking-tight">
              <span className="grid h-7 w-7 place-items-center rounded-lg bg-ink text-[13px] font-bold text-white">M</span>
              <span>MartGrid</span>
            </Link>
            <Nav />
            <Heartbeat />
          </div>
        </header>
        <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6 sm:py-8">{children}</main>
        <footer className="border-t border-line bg-white">
          <div className="mx-auto flex max-w-7xl flex-col gap-1 px-4 py-5 text-xs text-muted sm:flex-row sm:justify-between sm:px-6">
            <p>A case study built by Puneet Shukla for talabat&apos;s DMarts Network Management team. Not affiliated with talabat.</p>
            <p>All stores, stock and orders are simulated.</p>
          </div>
        </footer>
      </body>
    </html>
  );
}
