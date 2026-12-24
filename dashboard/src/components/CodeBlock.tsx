'use client';

import React, { useState } from 'react';
import { Check, Copy, Terminal } from 'lucide-react';

interface CodeBlockProps {
  code: string;
  language?: string;
  title?: string;
  compact?: boolean;
}

export function CodeBlock({
  code,
  language = 'bash',
  title,
  compact = false,
}: CodeBlockProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard restriction
    }
  };

  return (
    <div className="overflow-hidden rounded-xl border border-white/[0.08] bg-[#070A10]">
      <div className="flex items-center justify-between border-b border-white/[0.08] bg-[#0D121C] px-3.5 py-2">
        <div className="flex items-center gap-2">
          <Terminal className="h-3.5 w-3.5 text-slate-400" />
          <span className="font-mono text-xs text-slate-300">
            {title || language.toUpperCase()}
          </span>
          {title && (
            <span className="rounded bg-white/[0.05] px-1.5 py-0.5 font-mono text-[10px] uppercase text-slate-400">
              {language}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.08] bg-white/[0.03] px-2 py-1 font-mono text-[11px] text-slate-300 transition-colors hover:border-white/20 hover:text-white"
        >
          {copied ? (
            <>
              <Check className="h-3 w-3 text-emerald-400" />
              <span className="text-emerald-400">Copied</span>
            </>
          ) : (
            <>
              <Copy className="h-3 w-3" />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>
      <pre
        className={`overflow-x-auto font-mono text-[12px] leading-relaxed text-slate-200 ${
          compact ? 'p-3' : 'p-4'
        }`}
      >
        <code>{code}</code>
      </pre>
    </div>
  );
}
