import { Batch, fileClaim, setBatchMaxClaims } from "../simulator";
import { ErrorCode, MAX_CLAIMS_PER_UNIT } from "../../constants";

describe("fileClaim", () => {
  const defaultBatch: Batch = {
    id: "batch-1",
    brand: "brand-x",
    max_claims: undefined,
    claims_used: 0,
  };

  it("fallbacks to MAX_CLAIMS_PER_UNIT when batch.max_claims is undefined", () => {
    const result = fileClaim(defaultBatch, 50);
    expect(result.success).toBe(true);
    expect(MAX_CLAIMS_PER_UNIT).toBe(1000);
  });

  it("rejects when unit.claims_used >= batch.max_claims", () => {
    const batchWithLimit: Batch = {
      ...defaultBatch,
      max_claims: 30,
    };
    const result = fileClaim(batchWithLimit, 50);
    expect(result.success).toBe(false);
    expect(result.error).toBe(ErrorCode.CLAIM_LIMIT_REACHED);
  });

  it("accepts when unit.claims_used < batch.max_claims", () => {
    const batchWithLimit: Batch = {
      ...defaultBatch,
      max_claims: 100,
    };
    const result = fileClaim(batchWithLimit, 50);
    expect(result.success).toBe(true);
  });

  it("rejects when claims_used >= max_claims with Some(0) even at 0 claims used", () => {
    const batchWithZero: Batch = {
      id: "batch-2",
      brand: "brand-y",
      max_claims: 0,
      claims_used: 0,
    };
    const result = fileClaim(batchWithZero, 0);
    expect(result.success).toBe(false);
    expect(result.error).toBe(ErrorCode.CLAIM_LIMIT_REACHED);
  });

  it("rejects when claims_used >= max_claims even with Some(0) and claims_used > 0", () => {
    const batchWithZero: Batch = {
      id: "batch-3",
      brand: "brand-y",
      max_claims: 0,
      claims_used: 1,
    };
    const result = fileClaim(batchWithZero, 1);
    expect(result.success).toBe(false);
    expect(result.error).toBe(ErrorCode.CLAIM_LIMIT_REACHED);
  });

  it("per-batch override higher than global default", () => {
    const batchHigher: Batch = {
      id: "batch-4",
      brand: "brand-z",
      max_claims: 5000,
      claims_used: 100,
    };
    const result = fileClaim(batchHigher, 100);
    expect(result.success).toBe(true);
  });

  it("per-batch override lower than global default", () => {
    const batchLower: Batch = {
      id: "batch-5",
      brand: "brand-w",
      max_claims: 50,
      claims_used: 60,
    };
    const result = fileClaim(batchLower, 60);
    expect(result.success).toBe(false);
    expect(result.error).toBe(ErrorCode.CLAIM_LIMIT_REACHED);
  });
});

describe("setBatchMaxClaims", () => {
  it("rejects when no admin key provided", () => {
    const result = setBatchMaxClaims("brand-x", "batch-1", 100);
    expect(result.success).toBe(false);
    expect(result.error).toBe(ErrorCode.UNAUTHORIZED);
  });

  it("accepts when admin key provided", () => {
    const result = setBatchMaxClaims("brand-x", "batch-1", 100, "admin-key-123");
    expect(result.success).toBe(true);
    expect(result.event).toBe(
      "BatchClaimLimitUpdated:brand-x:batch-1:100",
    );
  });

  it("accepts undefined max_claims (clears per-batch override)", () => {
    const result = setBatchMaxClaims("brand-x", "batch-1", undefined, "admin-key-123");
    expect(result.success).toBe(true);
    expect(result.event).toBe(
      "BatchClaimLimitUpdated:brand-x:batch-1:None",
    );
  });
});