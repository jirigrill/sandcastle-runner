import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  FAST_VERIFY_MAX_DIFF_FILES,
  FAST_VERIFY_MAX_DIFF_LINES,
  selectVerifierModels,
} from "../src/verifier.js";

const MODELS = ["opencode/v1#high", "opencode/v2#high"] as const;

describe("selectVerifierModels", () => {
  it("uses full multi-verifier consensus by default even on small diffs", () => {
    expect(
      selectVerifierModels({
        verifierModels: MODELS,
        fastVerify: false,
        diffStats: { changedFiles: 1, changedLines: 5 },
      }),
    ).toEqual(MODELS);
  });

  it("uses only verifierModels[0] on small clean ticket diffs when fastVerify is enabled", () => {
    expect(
      selectVerifierModels({
        verifierModels: MODELS,
        fastVerify: true,
        diffStats: {
          changedFiles: FAST_VERIFY_MAX_DIFF_FILES,
          changedLines: FAST_VERIFY_MAX_DIFF_LINES,
        },
      }),
    ).toEqual(["opencode/v1#high"]);
  });

  it("escalates to full consensus for large diffs, gate retries, or final integration review", () => {
    const base = {
      verifierModels: MODELS,
      fastVerify: true,
      diffStats: { changedFiles: 1, changedLines: 5 },
    };
    expect(
      selectVerifierModels({
        ...base,
        diffStats: { changedFiles: 1, changedLines: FAST_VERIFY_MAX_DIFF_LINES + 1 },
      }),
    ).toEqual(MODELS);
    expect(
      selectVerifierModels({
        ...base,
        diffStats: { changedFiles: FAST_VERIFY_MAX_DIFF_FILES + 1, changedLines: 5 },
      }),
    ).toEqual(MODELS);
    expect(
      selectVerifierModels({ ...base, hadDeterministicGateFailure: true }),
    ).toEqual(MODELS);
    expect(selectVerifierModels({ ...base, isFinalReview: true })).toEqual(MODELS);
    expect(selectVerifierModels({ ...base, diffStats: null })).toEqual(MODELS);
  });

  it("PBT: fastVerify selects either all verifiers or exactly verifierModels[0]", () => {
    fc.assert(
      fc.property(
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        fc.integer({ min: 0, max: 400 }),
        fc.integer({ min: 0, max: 20 }),
        (fastVerify, isFinalReview, hadDeterministicGateFailure, changedLines, changedFiles) => {
          const selected = selectVerifierModels({
            verifierModels: MODELS,
            fastVerify,
            isFinalReview,
            hadDeterministicGateFailure,
            diffStats: { changedLines, changedFiles },
          });
          const smallClean =
            changedLines <= FAST_VERIFY_MAX_DIFF_LINES &&
            changedFiles <= FAST_VERIFY_MAX_DIFF_FILES &&
            !isFinalReview &&
            !hadDeterministicGateFailure;
          expect(selected).toEqual(fastVerify && smallClean ? [MODELS[0]] : MODELS);
        },
      ),
      { numRuns: 80 },
    );
  });
});
