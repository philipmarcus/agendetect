'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { ArrowRight, Menu, X } from 'lucide-react';

export function BrandMark({
  compact = false,
  showTag = false,
}: {
  compact?: boolean;
  showTag?: boolean;
}) {
  return (
    <div className="inline-flex items-center gap-2.5">
      <div className="flex h-7 w-7 items-center justify-center rounded-md border border-white/15 bg-[#111113] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]">
        <svg viewBox="0 0 20 20" className="h-3.5 w-3.5 text-white" fill="none">
          <path
            d="M10 2.25L16.75 6.125V13.875L10 17.75L3.25 13.875V6.125L10 2.25Z"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinejoin="round"
          />
          <path
            d="M3.5 6.25L10 10L16.5 6.25M10 10V17.5"
            stroke="currentColor"
            strokeWidth="1.35"
            strokeOpacity="0.65"
            strokeLinejoin="round"
          />
        </svg>
      </div>
      <span
        className={`font-semibold tracking-tight text-white ${
          compact ? 'text-sm' : 'text-[15px]'
        }`}
      >
        agendetect
      </span>
      {showTag && (
        <span className="rounded-full border border-white/10 bg-white/[0.03] px-2 py-0.5 font-mono text-[10px] font-medium tracking-tight text-zinc-400">
          MCP Cloud
        </span>
      )}
    </div>
  );
}

export function Navbar() {
  const [mobileOpen, setMobileOpen] = useState(false);

  return (
    <header className="sticky top-0 z-50 border-b border-white/[0.08] bg-[#09090B]/85 backdrop-blur-md">
      <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-4 sm:px-6 lg:px-8">
        <Link href="/" className="focus:outline-none">
          <BrandMark showTag />
        </Link>

        <nav className="hidden items-center gap-7 text-[13px] font-medium text-zinc-400 md:flex">
          <Link href="/#how-it-works" className="transition-colors hover:text-white">
            How It Works
          </Link>
          <Link href="/#demo" className="transition-colors hover:text-white">
            Interactive Demo
          </Link>
          <Link href="/#mcp-setup" className="transition-colors hover:text-white">
            MCP Setup
          </Link>
          <Link href="/#pricing" className="transition-colors hover:text-white">
            Pricing
          </Link>
          <Link href="/docs" className="transition-colors hover:text-white">
            Docs
          </Link>
        </nav>

        <div className="hidden items-center gap-3 md:flex">
          <Link
            href="/dashboard"
            className="group inline-flex items-center gap-1.5 rounded-lg bg-white px-3.5 py-1.5 text-[13px] font-medium text-zinc-950 transition-colors hover:bg-zinc-200"
          >
            <span>HITL Console</span>
            <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
          </Link>
        </div>

        <button
          type="button"
          onClick={() => setMobileOpen((v) => !v)}
          className="inline-flex items-center justify-center rounded-lg border border-white/10 bg-[#111113] p-1.5 text-zinc-300 hover:text-white md:hidden"
          aria-label="Toggle Menu"
        >
          {mobileOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
        </button>
      </div>

      {mobileOpen && (
        <div className="border-t border-white/[0.08] bg-[#111113] px-4 py-4 md:hidden">
          <div className="flex flex-col space-y-3 text-[13px] font-medium text-zinc-300">
            <Link
              href="/#how-it-works"
              onClick={() => setMobileOpen(false)}
              className="hover:text-white"
            >
              How It Works
            </Link>
            <Link
              href="/#demo"
              onClick={() => setMobileOpen(false)}
              className="hover:text-white"
            >
              Interactive Demo
            </Link>
            <Link
              href="/#mcp-setup"
              onClick={() => setMobileOpen(false)}
              className="hover:text-white"
            >
              MCP Setup
            </Link>
            <Link
              href="/#pricing"
              onClick={() => setMobileOpen(false)}
              className="hover:text-white"
            >
              Pricing
            </Link>
            <Link
              href="/docs"
              onClick={() => setMobileOpen(false)}
              className="hover:text-white"
            >
              Docs
            </Link>
            <Link
              href="/dashboard"
              onClick={() => setMobileOpen(false)}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-white px-3.5 py-2 text-center font-medium text-zinc-950 hover:bg-zinc-200"
            >
              <span>HITL Console</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        </div>
      )}
    </header>
  );
}
