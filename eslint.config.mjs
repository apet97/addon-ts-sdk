import sdkConfig from "./addon-sdk/eslint.config.mjs";

export default [
  {
    ignores: [
      "**/.wrangler/**",
      "**/dist/**",
      "**/coverage/**",
      "addon-sdk/src/clockify/generated/**",
      // Each shape is linted with the rules of its own project: addon-sdk/tests/shapes.test.ts.
      "create-clockify-addon/shapes/**",
      // scripts/agent-docs.mjs checks each written handler against the generated types of its recipe project.
      "scripts/recipes/handlers/**",
    ],
  },
  ...sdkConfig,
];
