// Browser tests (`pnpm test:e2e`, after `pnpm build`): playwright-core driven from Vitest. Not `@playwright/test`,
// whose runner bundles a Babel TypeScript loader (see the e2e README section).
// `e2e/captcha-rejection.test.ts` needs Auth configured with Cloudflare's always-fail Turnstile test secret, so it runs
// in its own pass (`ENDUVA_E2E_CAPTCHA_FAIL=1`, `pnpm test:e2e:captcha-fail`) rather than against the default stack.
const captchaFail = process.env['ENDUVA_E2E_CAPTCHA_FAIL'] === '1';

export default {
  test: {
    include: [captchaFail ? 'e2e/captcha-rejection.test.ts' : 'e2e/**/*.test.ts'],
    exclude: captchaFail ? [] : ['e2e/captcha-rejection.test.ts'],
    // Vite allows one preview server per project at a time, and each file starts its own.
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
};
