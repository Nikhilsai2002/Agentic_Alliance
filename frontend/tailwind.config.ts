import type { Config } from "tailwindcss";

export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  darkMode: ["class", '[data-theme="dark"]'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"Plus Jakarta Sans"', '"Inter"', "system-ui", "sans-serif"],
        hi: ['"Noto Sans Devanagari"', '"Plus Jakarta Sans"', "sans-serif"],
        mono: ["ui-monospace", "SFMono-Regular", "Consolas", "monospace"],
      },
      colors: {
        bg: "var(--bg)",
        surface: "var(--surface)",
        "surface-2": "var(--surface-2)",
        ink: "var(--ink)",
        "ink-2": "var(--ink-2)",
        line: "var(--line)",
        brand: {
          emerald: "#0B9B6C",
          mint: "#DDF4EA",
          slate: "#243442",
          teal: "#0FB5AE",
        },
        role: {
          DEFAULT: "var(--role-accent)",
          strong: "var(--role-accent-strong)",
          soft: "var(--role-accent-soft)",
        },
        risk: {
          red: "#D92D20",
          amber: "#F79009",
          green: "#12B76A",
        },
      },
      borderRadius: {
        "2xl": "1rem",
      },
      boxShadow: {
        soft: "var(--shadow-soft)",
        lift: "var(--shadow-lift)",
        glass: "var(--shadow-glass)",
      },
      gridTemplateColumns: {
        15: "repeat(15, minmax(0, 1fr))",
        30: "repeat(30, minmax(0, 1fr))",
      },
    },
  },
  plugins: [],
} satisfies Config;
