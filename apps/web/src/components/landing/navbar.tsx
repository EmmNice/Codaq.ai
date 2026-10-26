"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Menu, X } from "lucide-react";
import { Logo } from "@codaq/ui";
import { cn } from "@codaq/ui";

const links = [
  { href: "/features", label: "Product" },
  { href: "/platform", label: "Platform" },
  { href: "/pricing", label: "Pricing" },
  { href: "/community", label: "Community" },
  { href: "/docs", label: "Docs" },
];

export function Navbar() {
  const [scrolled, setScrolled] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  return (
    <header
      className={cn(
        "fixed inset-x-0 top-0 z-50 transition-all duration-300",
        scrolled || open ? "border-b border-line-soft bg-obsidian/85 backdrop-blur-xl" : "bg-transparent",
      )}
    >
      <nav className="mx-auto flex h-16 max-w-7xl items-center justify-between px-5 lg:px-8" aria-label="Main">
        <Link href="/" aria-label="Codaq home" className="rounded-lg">
          <Logo markClassName="size-7" textClassName="text-[1.35rem]" />
        </Link>

        <div className="hidden items-center gap-1 md:flex">
          {links.map((l) => (
            <Link key={l.href} href={l.href} className="btn-ghost px-3 py-2 font-medium">
              {l.label}
            </Link>
          ))}
        </div>

        <div className="hidden items-center gap-2 md:flex">
          <Link href="/login" className="btn-ghost font-medium">
            Log in
          </Link>
          <Link href="/signup" className="btn-primary">
            Start building
          </Link>
        </div>

        <button
          type="button"
          className="btn-ghost p-2 md:hidden"
          aria-label={open ? "Close menu" : "Open menu"}
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          {open ? <X className="size-5" /> : <Menu className="size-5" />}
        </button>
      </nav>

      {open && (
        <div className="border-t border-line-soft px-5 pb-6 md:hidden">
          <div className="flex flex-col gap-1 pt-3">
            {links.map((l) => (
              <Link key={l.href} href={l.href} className="btn-ghost justify-start" onClick={() => setOpen(false)}>
                {l.label}
              </Link>
            ))}
          </div>
          <div className="mt-4 grid grid-cols-2 gap-2">
            <Link href="/login" className="btn-outline">
              Log in
            </Link>
            <Link href="/signup" className="btn-primary">
              Start free
            </Link>
          </div>
        </div>
      )}
    </header>
  );
}
