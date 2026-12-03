# Working on lobstah

- Before you write anything a person reads in the product (screens, buttons, errors, emails, texts, notifications), read the `product-copy` skill in full.
- A PR carries only its change.
- Edit docs only when user-facing behavior changes.
- Do not add CSS or style tests.
- Do not commit screenshots.
- **No extraneous comments.** Don't write comments that explain code. Make the code say it: name variables, functions and types for what they mean, extract a well-named function instead of commenting a block, and encode invariants in types or tests. Context that changes over time (why a workaround exists, ticket links, plans) goes in the commit message, PR or issue.
  Allowed: lint and type-checker directives (`eslint-disable…`, `@ts-expect-error`, `biome-ignore`, `prettier-ignore`, `c8 ignore`, `swiftlint:disable`, triple-slash `/// <reference>`), `TODO` comments, shebang lines, license headers, generated or vendored files, and applied database migrations. The site's HTML build directives (`<!-- include … -->`, `<!-- icon … -->`) and test and bundler annotations (`@vitest-environment`, `@__PURE__`) are code, not comments.
  `pnpm test` fails on any other comment (`test/comments.test.ts`). `node scripts/comments.mjs check` lists them, and `node scripts/comments.mjs strip <path>` removes them. The allowlist and the excluded paths are at the top of that script.
