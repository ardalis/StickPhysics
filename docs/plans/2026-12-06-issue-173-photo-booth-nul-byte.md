# Issue #173 — photo-booth.spec.ts has a literal NUL byte

Issue: https://github.com/ardalis/StickPhysics/issues/173 (relates to #169)

`e2e/photo-booth.spec.ts` compares the JPEG's JFIF identifier with a string literal holding a raw
NUL byte, so git classifies the file as binary (`git ls-files --eol` reports `i/-text`) and diffs
show "Binary files differ". It is the only tracked file git treats that way.

## Phase 1 — Fix

- [x] Replace the string comparison with a byte comparison:
      `[...jpeg.subarray(6, 11)]` against `[0x4a, 0x46, 0x49, 0x46, 0]` ("JFIF" plus its
      terminating zero), so the assertion is unchanged in strength and the source is plain ASCII.
- [x] Confirm `git ls-files --eol e2e/photo-booth.spec.ts` reports `i/lf` (text) and
      `git diff` shows a text diff.

## Phase 2 — Tests

- [x] No new tests: the change is to a test itself. Run `e2e/photo-booth.spec.ts` with
      `npm run test:e2e` to show the rewritten assertion still passes against a real print JPEG.

## Phase 3 — Independent review

- [x] A separate agent reviews the diff against the acceptance criteria; address significant
      findings.

## Phase 4 — Verification

- [x] `npm run verify` passes.
