"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { CloseIcon } from "@/components/brand/icons";
import { Logo } from "@/components/brand/logo";

const nav = [
  { href: "#how", label: "How it works" },
  { href: "#features", label: "Features" },
  { href: "#developers", label: "Developers" },
];

export function SiteHeader() {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) {
      document.body.style.overflow = "";
      return;
    }
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = "";
    };
  }, [open]);

  return (
    <div className="mx-auto w-full max-w-[1200px] px-6 sm:px-8">
      <div className="flex items-center justify-between gap-4 py-[18px] sm:py-[22px]">
        <Link href="/" aria-label="Thinklessly home" className="transition-opacity hover:opacity-90">
          <Logo size={34} wordmarkSize={22} wordmarkColor="#FFFFFF" />
        </Link>

        <nav aria-label="Primary" className="hidden items-center gap-6 text-[15px] text-[#C9CCD6] md:flex md:gap-7">
          {nav.map((item) => (
            <a
              key={item.href}
              href={item.href}
              className="relative transition-colors duration-200 hover:text-white after:absolute after:-bottom-1 after:left-0 after:h-px after:w-0 after:bg-[#C8F23B] after:transition-all after:duration-300 hover:after:w-full"
            >
              {item.label}
            </a>
          ))}
        </nav>

        <div className="hidden items-center gap-2.5 md:flex">
          <Link
            href="/login"
            className="rounded-xl px-4 py-2.5 text-[15px] font-medium text-white transition-colors hover:bg-white/5"
          >
            Sign in
          </Link>
          <Link
            href="/register"
            className="rounded-xl bg-[#C8F23B] px-5 py-2.5 text-[15px] font-semibold text-[#0E0F13] transition-all duration-200 hover:bg-[#d4ff4a] hover:shadow-[0_10px_28px_rgba(200,242,59,0.25)] active:scale-[0.98]"
          >
            Get started
          </Link>
        </div>

        <button
          type="button"
          onClick={() => setOpen(true)}
          className="flex h-10 w-10 items-center justify-center rounded-xl border border-[#2A2D38] text-white transition-colors hover:bg-[#1E2028] md:hidden"
          aria-label="Open navigation"
          aria-expanded={open}
          aria-controls="marketing-mobile-nav"
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
            <path d="M4 7h16M4 12h16M4 17h16" />
          </svg>
        </button>
      </div>

      {open ? (
        <div className="fixed inset-0 z-50 md:hidden" role="dialog" aria-modal="true" aria-label="Navigation">
          <button
            type="button"
            className="animate-fade absolute inset-0 bg-black/60 backdrop-blur-[2px]"
            onClick={() => setOpen(false)}
            aria-label="Close navigation"
          />
          <div
            id="marketing-mobile-nav"
            className="animate-slide-left absolute inset-y-0 left-0 flex w-[280px] max-w-[85vw] flex-col gap-7 bg-[#0E0F13] px-4 py-6 text-white shadow-2xl"
          >
            <div className="flex items-center justify-between px-2">
              <Link href="/" aria-label="Thinklessly home" onClick={() => setOpen(false)}>
                <Logo size={30} wordmarkSize={19} wordmarkColor="#FFFFFF" />
              </Link>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="flex h-9 w-9 items-center justify-center rounded-lg text-[#B4B8C6] transition-colors hover:bg-[#1E2028] hover:text-white"
                aria-label="Close navigation"
              >
                <CloseIcon size={18} />
              </button>
            </div>

            <nav aria-label="Primary" className="flex flex-col gap-1">
              {nav.map((item) => (
                <a
                  key={item.href}
                  href={item.href}
                  onClick={() => setOpen(false)}
                  className="rounded-xl px-3.5 py-3 text-[16px] font-medium text-[#C9CCD6] transition-colors hover:bg-[#1E2028] hover:text-white"
                >
                  {item.label}
                </a>
              ))}
            </nav>

            <div className="mt-auto flex flex-col gap-2.5 border-t border-[#20222B] pt-5">
              <Link
                href="/login"
                onClick={() => setOpen(false)}
                className="rounded-xl border border-[#2A2D38] px-4 py-3 text-center text-[15px] font-medium text-white transition-colors hover:bg-[#1E2028]"
              >
                Sign in
              </Link>
              <Link
                href="/register"
                onClick={() => setOpen(false)}
                className="rounded-xl bg-[#C8F23B] px-4 py-3 text-center text-[15px] font-semibold text-[#0E0F13] transition-colors hover:bg-[#d4ff4a]"
              >
                Get started
              </Link>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
