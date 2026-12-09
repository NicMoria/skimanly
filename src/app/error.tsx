'use client';

import { useEffect } from 'react';

/** Last-resort screen for a crash inside the page (the root layout and its styles still work). */
export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error('[skitour] page crashed', error);
  }, [error]);

  return (
    <main className="fixed inset-0 flex items-center justify-center bg-slate-100 p-6">
      <div className="w-full max-w-sm rounded-3xl bg-white p-6 text-center shadow-float">
        <h1 className="text-[20px] font-semibold text-slate-900">Something went wrong</h1>
        <p className="mt-2 text-[15px] leading-relaxed text-slate-600">
          The app hit an error. Reload to try again. In the meantime, check the official SLF bulletin before you go.
        </p>
        <div className="mt-5 flex flex-col gap-2">
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="h-11 rounded-full bg-slate-900 text-[15px] font-medium text-white"
          >
            Reload
          </button>
          <button type="button" onClick={reset} className="h-11 rounded-full text-[15px] font-medium text-slate-700">
            Try without reloading
          </button>
          <a
            href="https://www.slf.ch/en/avalanche-bulletin-and-snow-situation/"
            target="_blank"
            rel="noreferrer"
            className="inline-flex h-11 items-center justify-center text-[14px] font-medium text-sky-700"
          >
            Open the SLF bulletin
          </a>
        </div>
      </div>
    </main>
  );
}
