import type { Config } from "tailwindcss";

const config: Config = {
  darkMode: ["class"],
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        sae: {
          canvas: "#161616",
          panel: "#1E1E1E",
          amber: "#FFB020",
          "amber-soft": "#F3A93C",
          alert: "#B84A3E",
          waveform: "#EAEAEC",
        },
        daw: {
          dark: "#161616",
          panel: "#1E1E1E",
          neon: "#FFB020",
          record: "#B84A3E",
        },
      },
      animation: {
        "record-breathe":
          "record-breathe 2s cubic-bezier(0.4, 0, 0.6, 1) infinite",
        "timecode-flash":
          "timecode-flash 0.6s cubic-bezier(0.4, 0, 0.6, 1) 3",
      },
      keyframes: {
        "record-breathe": {
          "0%, 100%": {
            opacity: "1",
            boxShadow: "0 0 12px 2px rgba(184, 74, 62, 0.8)",
          },
          "50%": {
            opacity: ".4",
            boxShadow: "0 0 2px 0px rgba(184, 74, 62, 0.1)",
          },
        },
        "timecode-flash": {
          "0%, 100%": {
            opacity: "1",
            textShadow: "0 0 8px rgba(255, 176, 32, 0.9)",
          },
          "50%": {
            opacity: "0.35",
            textShadow: "none",
          },
        },
      },
    },
  },
  plugins: [require("tailwindcss-animate")],
};

export default config;
