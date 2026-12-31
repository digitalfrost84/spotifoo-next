import { defineConfig, mergeConfig } from 'vitest/config';
import viteConfig from './vite.config';

/**
 * Test files that mutate process-wide state (globalThis, module mocks, or fake
 * timers) run in isolated VM worker threads. Pure unit tests share a single
 * worker thread without per-file re-isolation to avoid repeated module transforms.
 *
 * Add any new test file that uses vi.mock, vi.doMock, vi.stubGlobal,
 * vi.useFakeTimers, or globalThis mutations to ISOLATED_TEST_FILES.
 */
export const ISOLATED_TEST_FILES = [
  'tests/lyricsSubsong.test.ts',
  'tests/onlineArtwork.test.ts',
  'tests/pointerDragSession.test.ts',
  'tests/webview2Bridge.test.ts',
];

const maxWorkersEnv = Number.parseInt(process.env.VITEST_MAX_WORKERS ?? '', 10);
const isolatedMaxThreads =
  Number.isFinite(maxWorkersEnv) && maxWorkersEnv > 0 ? maxWorkersEnv : 2;

export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      projects: [
        {
          extends: true,
          test: {
            name: 'unit',
            include: ['tests/**/*.test.ts'],
            exclude: ISOLATED_TEST_FILES,
            pool: 'threads',
            isolate: false,
            poolOptions: {
              threads: {
                singleThread: true,
              },
            },
          },
        },
        {
          extends: true,
          test: {
            name: 'isolated',
            include: ISOLATED_TEST_FILES,
            pool: 'vmThreads',
            isolate: true,
            poolOptions: {
              vmThreads: {
                maxThreads: isolatedMaxThreads,
              },
            },
          },
        },
      ],
    },
  }),
);
