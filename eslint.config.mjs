import sdkConfig from "./addon-sdk/eslint.config.mjs";

export default [
  {
    ignores: [
      "**/.wrangler/**",
      "**/dist/**",
      "**/coverage/**",
      "addon-sdk/src/clockify/generated/**",
    ],
  },
  ...sdkConfig,
];
