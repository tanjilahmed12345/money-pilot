import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    environment: "node",
    // Tests mutate process.env.TZ at runtime; keep each worker in its own process.
    pool: "forks",
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
  },
});
