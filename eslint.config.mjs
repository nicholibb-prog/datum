import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Item 200: local backups, archived task scratch and review dumps are not
    // source. Linting them reported 6 errors and 26 warnings that no one fixes
    // and that hid the real count.
    "_bak*/**",
    ".scratch/**",
    "out-*/**",
  ]),
]);

export default eslintConfig;
