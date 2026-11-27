"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";

const LINKS = [
  { href: "/network", label: "Network" },
  { href: "/orders", label: "Orders" },
  { href: "/inventory", label: "Inventory" },
  { href: "/replenishment", label: "Replenishment" },
  { href: "/events", label: "Events" },
  { href: "/metrics", label: "Metrics" },
  { href: "/lab", label: "Consistency lab" },
  { href: "/docs", label: "Docs" },
];

export function Nav() {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  const active = (href: string) => path === href || path.startsWith(`${href}/`);
  return (
    <>
      <nav className="hidden flex-1 items-center gap-1 overflow-x-auto lg:flex">
        {LINKS.map((l) => (
          <Link
            key={l.href}
            href={l.href}
            className={`whitespace-nowrap rounded-full px-3 py-1.5 text-sm transition-colors ${active(l.href) ? "bg-ink text-white" : "text-muted hover:bg-black/5 hover:text-ink"}`}
          >
            {l.label}
          </Link>
        ))}
      </nav>
      <div className="flex-1 lg:hidden" />
      <button aria-label="Menu" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="btn btn-ghost lg:hidden">
        {open ? "Close" : "Menu"}
      </button>
      {open && (
        <div className="absolute left-0 right-0 top-full border-b border-line bg-white shadow-sm lg:hidden">
          <nav className="mx-auto grid max-w-7xl grid-cols-2 gap-1 p-3 sm:grid-cols-4">
            {LINKS.map((l) => (
              <Link
                key={l.href}
                href={l.href}
                onClick={() => setOpen(false)}
                className={`rounded-xl px-3 py-2.5 text-sm transition-colors ${active(l.href) ? "bg-ink text-white" : "hover:bg-black/5"}`}
              >
                {l.label}
              </Link>
            ))}
          </nav>
        </div>
      )}
    </>
  );
}
