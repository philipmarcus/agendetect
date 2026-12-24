'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { ArrowRight, ExternalLink, Menu, ShieldCheck, X } from 'lucide-react';

export function BrandMark({ compact = false }: { compact?: boolean }) {
  return (
    <div className="flex items-center gap-2.5">
      <div className="relative flex h-8 w-8 items-center justify-center rounded-lg border border-emerald-500/30 bg-[#0D121C] shadow-[0_0_20px_rgba(16,185,129,0.12)]">
        <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none">
          <path
            d="M12 2.75L19.5 6.5V12.25C19.5 16.95 16.25 20.9 12 22C7.75 20.9 4.5 16.95 4.5 12.25V6.5L12 2.75Z"
            stroke="#10B981"
            strokeWidth="1.75"
            fill="rgba(16,185,129,0.12)"
          />
          <circle cx="12" cy="12" r="2.5" fill="#38BDF8" />
          <path
            d="M12 6.75V8.75M12 15.25V17.25M6.75 12H8.75M15.25 12H17.25"
            stroke="#38BDF8"
            strokeWidth="1.4"
            strokeLinecap="round"
          />
        </svg>
      </div>
      <div className="flex items-baseline gap-2">
        <span className="text-[15px] font-semibold tracking-tight text-white">
          Agen<span className="text-emerald-400">Detect</span>
        </span>
        {!compact && (
          <span className="hidden rounded border border-white/10 bg-white/[0.03] px-1.5 py-0.5 font-mono text-[10px] font-medium text-slate-400 sm:inline-block">
            RFC-9421
          </span>
        )}
      </div>
    </div>
  );
}

export function Navbar() {
  const [mobileOpen, setMobileOpen] = useState(false);
  const demoUrl = process.env.NEXT_PUBLIC_DEMO_URL || 'https://demo.agendetect.com';

  return (
    <header className="sticky top-0 z-50 border-b border-white/[0.08] bg-[#070A10]/85 backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-7xl items-center justify-between px-4 sm:px-6 lg:px-8">
        <Link href="/" className="focus:outline-none">
          <BrandMark />
        </Link>

        <nav className="hidden items-center gap-6 text-[13px] font-medium text-slate-300 lg:flex">
          <Link href="/#architecture" className="transition-colors hover:text-white">
            Architecture
          </Link>
          <Link href="/#sandbox" className="transition-colors hover:text-white">
            Live Sandbox
          </Link>
          <Link href="/#protocol" className="transition-colors hover:text-white">
            Self-ID Protocol
          </Link>
          <Link href="/#pricing" className="transition-colors hover:text-white">
            Pricing
          </Link>
          <Link href="/docs" className="transition-colors hover:text-white">
            Docs
          </Link>
          <a
            href={demoUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-slate-400 transition-colors hover:text-sky-400"
          >
            <span>Protected Demo Store</span>
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
        </nav>

        <div className="hidden items-center gap-3 lg:flex">
          <Link
            href="/dashboard"
            className="group inline-flex items-center gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3.5 py-2 text-[13px] font-semibold text-emerald-300 transition-all hover:border-emerald-400 hover:bg-emerald-500/25 hover:text-white"
          >
            <ShieldCheck className="h-4 w-4 text-emerald-400" />
            <span>Live Control Plane</span>
            <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
          </Link>
        </div>

        <button
          type="button"
          onClick={() => setMobileOpen((v) => !v)}
          className="inline-flex items-center justify-center rounded-lg border border-white/10 bg-[#0D121C] p-2 text-slate-300 hover:text-white lg:hidden"
          aria-label="Toggle Menu"
        >
          {mobileOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
        </button>
      </div>

      {mobileOpen && (
        <div className="border-t border-white/[0.08] bg-[#0D121C] px-4 py-4 lg:hidden">
          <div className="flex flex-col space-y-3 text-sm font-medium text-slate-300">
            <Link href="/#architecture" onClick={() => setMobileOpen(false)}>
              Architecture
            </Link>
            <Link href="/#sandbox" onClick={() => setMobileOpen(false)}>
              Live Sandbox
            </Link>
            <Link href="/#protocol" onClick={() => setMobileOpen(false)}>
              Self-ID Protocol
            </Link>
            <Link href="/#pricing" onClick={() => setMobileOpen(false)}>
              Pricing
            </Link>
            <Link href="/docs" onClick={() => setMobileOpen(false)}>
              Docs
            </Link>
            <a
              href={demoUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 text-sky-400"
            >
              <span>Protected Demo Store</span>
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
            <Link
              href="/dashboard"
              onClick={() => setMobileOpen(false)}
              className="inline-flex items-center justify-center gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-4 py-2.5 text-center font-semibold text-emerald-300"
            >
              <span>Live Control Plane</span>
              <ArrowRight className="h-4 w-4" />
            </Link>
          </div>
        </div>
      )}
    </header>
  );
}
