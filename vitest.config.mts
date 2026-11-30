import { defineConfig } from "vitest/config";

// Two projects: the existing node tests, and `*.dom.test.tsx` component tests in happy-dom
// (dev-only dependency; React Testing Library cleanup is registered in vitest.dom.setup.ts).
export default defineConfig({
  resolve: { tsconfigPaths: true },
  // tsconfig has jsx: "preserve" (Next compiles JSX); tests need a real transform.
  oxc: { jsx: { runtime: "automatic" } },
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: "node",
          environment: "node",
          // Tests mutate process.env.TZ at runtime; keep each worker in its own process.
          pool: "forks",
          include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
          exclude: ["**/node_modules/**", "src/**/*.dom.test.tsx"],
        },
      },
      {
        extends: true,
        test: {
          name: "dom",
          environment: "happy-dom",
          pool: "forks",
          include: ["src/**/*.dom.test.tsx"],
          setupFiles: ["./vitest.dom.setup.ts"],
        },
      },
    ],
  },
});
