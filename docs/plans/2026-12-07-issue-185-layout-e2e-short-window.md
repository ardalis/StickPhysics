# Issue #185 — The 1024×320 stick panel layout check fails on CI's Linux

Issue: https://github.com/ardalis/StickPhysics/issues/185 (found while fixing CI on #184)

`e2e/layout.spec.ts`'s #152 check first asserts that the stick panel overflows its cap, so the
check means something. At 1024×320 it overflows by 8 px on Windows Chromium (content 244 px, cap
236 px). On CI's Linux fonts it fits, so `main`'s e2e job has failed since #155.

## Phase 1 — Fix

- [x] Test at 1024×280 instead of 320 (48 px of overflow locally). 240 stays.

## Phase 2 — Tests

- [x] The change is to the test itself. `e2e/layout.spec.ts` passes locally. CI on the PR is the
      Linux check.

## Phase 3 — Review

- [x] A one-line test change with its measurement in the issue. No separate review agent: it
      changes no shipped code.

## Phase 4 — Verification

- [x] `npm run verify` passes, and `e2e/layout.spec.ts` passes.
