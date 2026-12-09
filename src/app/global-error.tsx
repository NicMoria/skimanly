'use client';

import { useEffect } from 'react';

/**
 * Replaces the root layout when it crashes itself, so it brings its own <html>/<body> and inline styles
 * (globals.css may not be loaded here).
 */
export default function GlobalError({ error }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error('[skitour] app crashed', error);
  }, [error]);

  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          minHeight: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 24,
          background: '#f1f5f9',
          color: '#0f172a',
          fontFamily: 'system-ui, -apple-system, sans-serif',
        }}
      >
        <div style={{ maxWidth: 360, textAlign: 'center' }}>
          <h1 style={{ fontSize: 20, fontWeight: 600, margin: 0 }}>Something went wrong</h1>
          <p style={{ fontSize: 15, lineHeight: 1.5, color: '#475569', margin: '8px 0 20px' }}>
            Reload to try again. In the meantime, check the official SLF bulletin before you go.
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            style={{
              height: 44,
              padding: '0 24px',
              border: 0,
              borderRadius: 999,
              background: '#0f172a',
              color: '#fff',
              fontSize: 15,
              fontWeight: 500,
            }}
          >
            Reload
          </button>
        </div>
      </body>
    </html>
  );
}
