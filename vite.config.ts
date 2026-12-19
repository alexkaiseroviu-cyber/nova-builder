import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const gatewayTarget =
  process.env.VITE_AI_GATEWAY_URL || "http://127.0.0.1:8787";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    proxy: {
      "/api": {
        target: gatewayTarget,
        changeOrigin: true,
      },
    },
  },
});
