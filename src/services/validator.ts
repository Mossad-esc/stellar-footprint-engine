import * as StellarSdk from "@stellar/stellar-sdk";

import { Network, isValidNetwork } from "../config/stellar";

const PASSPHRASES: Record<Network, string> = {
  mainnet: StellarSdk.Networks.PUBLIC,
  testnet: StellarSdk.Networks.TESTNET,
  futurenet: StellarSdk.Networks.FUTURENET,
};

// Strict base64: length must be a multiple of 4, padding only at the end (0-2 chars),
// and a length with remainder 1 is never valid base64.
const BASE64_RE =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export interface XdrValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

const SOROBAN_OPERATION_TYPES = new Set([
  "invokeHostFunction",
  "extendFootprintTtl",
  "restoreFootprint",
]);

/**
 * Validate XDR transaction for Soroban invokeHostFunction operation and network match.
 * @param xdr - Base64 encoded XDR transaction
 * @param network - Stellar network (mainnet, testnet, or futurenet)
 * @returns Validation result with valid flag, errors, and warnings
 */
export function validateXdr(
  xdr: string,
  network: Network,
): XdrValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  // 1. Validate strict base64 format
  if (!BASE64_RE.test(xdr)) {
    errors.push("Invalid XDR: must be valid base64");
    return { valid: false, errors, warnings };
  }

  // 2. Validate decoded byte length (not base64 character length)
  const MAX_XDR_BYTES = 100 * 1024; // 100KB
  const decodedBytes = Buffer.from(xdr, "base64").length;
  if (decodedBytes > MAX_XDR_BYTES) {
    errors.push("XDR too large: maximum 100kb");
    return { valid: false, errors, warnings };
  }

  // 3. Resolve network passphrase without requiring live RPC credentials
  if (!isValidNetwork(network)) {
    errors.push(`Network configuration not found for: ${network}`);
    return { valid: false, errors, warnings };
  }
  const networkPassphrase = PASSPHRASES[network];

  // 4. Parse XDR as a transaction
  let tx: StellarSdk.Transaction | StellarSdk.FeeBumpTransaction;
  try {
    tx = StellarSdk.TransactionBuilder.fromXDR(xdr, networkPassphrase);
  } catch {
    errors.push("Failed to parse XDR as a transaction");
    return { valid: false, errors, warnings };
  }

  // 5. Extract operations (handle fee bump transaction)
  const ops =
    tx instanceof StellarSdk.FeeBumpTransaction
      ? tx.innerTransaction.operations
      : tx.operations;

  if (ops.length === 0) {
    errors.push("Transaction contains no operations");
    return { valid: false, errors, warnings };
  }

  // 6. Classify operations
  const sorobanOps = ops.filter((op) => SOROBAN_OPERATION_TYPES.has(op.type));

  // 7. If any Soroban operations are present, enforce single-op Soroban rule
  if (sorobanOps.length > 0) {
    if (ops.length !== 1) {
      errors.push(
        "Soroban transactions must contain exactly one operation",
      );
      return { valid: false, errors, warnings };
    }
    return { valid: true, errors: [], warnings };
  }

  // 8. No Soroban operations at all
  errors.push(
    "Transaction must contain at least one Soroban operation (invokeHostFunction, extendFootprintTtl, or restoreFootprint)",
  );
  return { valid: false, errors, warnings };
}
