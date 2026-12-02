import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts", "apps/web/src/**/*.test.tsx"],
    testTimeout: 15_000,
    fileParallelism: false,
    pool: "threads",
  },
});
