import type { Config } from 'tailwindcss';

const BLUE = {
  50: '#eff4ff', 100: '#dbe6fe', 200: '#bfd2fd', 300: '#93b4fb', 400: '#6090f7',
  500: '#3b6ef0', 600: '#2557d6', 700: '#1d45b0', 800: '#1d3b8f', 900: '#1e3571', 950: '#172348',
};

const config: Config = {
  content: ['./app/**/*.{ts,tsx}', './components/**/*.{ts,tsx}', './lib/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        // Professional look (owner 2026-12-02: "lebih profesional, tidak
        // terlihat seperti AI yang buat"): neutral grey canvas, white surfaces,
        // ONE calm blue accent. Every existing indigo-* / violet-* / purple-*
        // class maps onto that blue, so no screen keeps the old purple glow.
        app: '#f5f6f8',
        line: '#e4e7ec',
        accent: { DEFAULT: '#2557d6', 600: '#1d45b0', soft: '#eff4ff' },
        brand: { 50: '#eff4ff', 100: '#dbe6fe', 500: '#3b6ef0', 600: '#2557d6', 700: '#1d45b0' },
        indigo: BLUE,
        violet: BLUE,
        purple: BLUE,
      },
      boxShadow: {
        card: '0 1px 2px rgba(16,24,40,.05)',
        soft: '0 4px 12px rgba(16,24,40,.08)',
      },
      fontFamily: {
        sans: ['Inter', 'ui-sans-serif', 'system-ui', '-apple-system', 'Segoe UI', 'Roboto', 'sans-serif'],
      },
    },
  },
  plugins: [],
};
export default config;
