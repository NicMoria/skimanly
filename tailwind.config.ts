import type { Config } from 'tailwindcss';

const config: Config = {
  content: ['./src/app/**/*.{js,ts,jsx,tsx,mdx}', './src/components/**/*.{js,ts,jsx,tsx,mdx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: [
          '-apple-system',
          'BlinkMacSystemFont',
          '"SF Pro Text"',
          'Inter',
          'system-ui',
          '"Segoe UI"',
          'Roboto',
          'sans-serif',
        ],
      },
      colors: {
        // Verdict colours (meaning only — see ARCHITECTURE.md)
        risk: {
          green: '#16a34a',
          orange: '#f59e0b',
          red: '#e11d48',
          unknown: '#94a3b8',
        },
        // EAWS danger levels
        eaws: {
          1: '#ccff66',
          2: '#ffff00',
          3: '#ff9900',
          4: '#ff0000',
          5: '#9102ff',
        },
      },
      boxShadow: {
        float: '0 1px 2px rgba(15, 23, 42, 0.06), 0 8px 24px -6px rgba(15, 23, 42, 0.16)',
        sheet: '0 -1px 0 rgba(15, 23, 42, 0.04), 0 -12px 40px -12px rgba(15, 23, 42, 0.22)',
      },
      transitionTimingFunction: {
        sheet: 'cubic-bezier(0.32, 0.72, 0, 1)',
      },
      keyframes: {
        'fade-in': {
          from: { opacity: '0' },
          to: { opacity: '1' },
        },
        'fade-up': {
          from: { opacity: '0', transform: 'translateY(6px)' },
          to: { opacity: '1', transform: 'translateY(0)' },
        },
        'slide-up': {
          from: { transform: 'translateY(100%)' },
          to: { transform: 'translateY(0)' },
        },
        'pop-in': {
          from: { opacity: '0', transform: 'scale(0.96) translateY(-4px)' },
          to: { opacity: '1', transform: 'scale(1) translateY(0)' },
        },
        shimmer: {
          '0%, 100%': { opacity: '0.55' },
          '50%': { opacity: '1' },
        },
      },
      animation: {
        'fade-in': 'fade-in 220ms ease-out both',
        'fade-up': 'fade-up 260ms cubic-bezier(0.32, 0.72, 0, 1) both',
        'slide-up': 'slide-up 380ms cubic-bezier(0.32, 0.72, 0, 1) both',
        'pop-in': 'pop-in 180ms cubic-bezier(0.32, 0.72, 0, 1) both',
        shimmer: 'shimmer 1.6s ease-in-out infinite',
      },
    },
  },
  plugins: [],
};

export default config;
