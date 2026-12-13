'use client';

import { useState } from 'react';
import { CheckIcon, CopyIcon } from './icons';

interface CodeBlockProps {
  title: string;
  language: string;
  code: string;
}

export function CodeBlock({ title, language, code }: CodeBlockProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    void navigator.clipboard.writeText(code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    });
  };

  return (
    <div className="overflow-hidden rounded-xl border border-[#203750] bg-[#07111F] shadow-xl">
      <div className="flex items-center justify-between border-b border-[#203750] bg-[#0B1728] px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex shrink-0 items-center gap-1.5" aria-hidden="true">
            <span className="h-2.5 w-2.5 rounded-full bg-[#203750]" />
            <span className="h-2.5 w-2.5 rounded-full bg-[#203750]" />
            <span className="h-2.5 w-2.5 rounded-full bg-[#36E0C0]/60" />
          </div>
          <span className="truncate font-mono text-xs font-medium text-[#F4F8FC]">{title}</span>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <span className="rounded border border-[#203750] bg-[#112238] px-2 py-0.5 font-mono text-[10px] font-semibold uppercase text-[#35BFFF]">
            {language}
          </span>
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded border border-[#203750] bg-[#112238] px-2.5 py-1 font-mono text-[11px] font-semibold text-[#F4F8FC] transition hover:border-[#36E0C0]"
          >
            {copied ? (
              <>
                <CheckIcon className="h-3.5 w-3.5 text-[#36E0C0]" />
                <span className="text-[#36E0C0]">Copied</span>
              </>
            ) : (
              <>
                <CopyIcon className="h-3.5 w-3.5 text-[#9BAFC2]" />
                <span>Copy</span>
              </>
            )}
          </button>
        </div>
      </div>

      <pre className="overflow-x-auto p-3.5 font-mono text-[11.5px] leading-relaxed text-[#F4F8FC] sm:p-4 sm:text-[12.5px]">
        <code>{code}</code>
      </pre>
    </div>
  );
}
