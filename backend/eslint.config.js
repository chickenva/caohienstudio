/**
 * eslint.config.js (Backend — Node.js CommonJS)
 * Cấu hình ESLint 9 flat config độc lập cho phân tích tĩnh mã nguồn backend.
 */
module.exports = [
  {
    ignores: ["node_modules/**", "uploads/**", "public/**", "templates/**"],
  },
  {
    files: ["**/*.js"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "commonjs",
      globals: {
        require: "readonly",
        module: "readonly",
        exports: "readonly",
        __dirname: "readonly",
        __filename: "readonly",
        process: "readonly",
        Buffer: "readonly",
        console: "readonly",
        setTimeout: "readonly",
        clearTimeout: "readonly",
        setInterval: "readonly",
        clearInterval: "readonly",
        URL: "readonly",
        URLSearchParams: "readonly",
        TextDecoder: "readonly",
        TextEncoder: "readonly",
        AbortSignal: "readonly",
        fetch: "readonly",
        global: "readonly",
      },
    },
    rules: {
      "no-undef": "error",
      "no-dupe-keys": "error",
      "no-duplicate-case": "error",
      "no-unreachable": "error",
      "no-const-assign": "error",
      "no-redeclare": "error",
      "valid-typeof": "error",
      "use-isnan": "error",
      "eqeqeq": ["warn", "smart"],
      "no-var": "warn",
      "no-unused-vars": ["warn", { argsIgnorePattern: "^_", caughtErrors: "none" }],
    },
  },
];
