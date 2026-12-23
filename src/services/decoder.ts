import * as StellarSdk from "@stellar/stellar-sdk";

import {
  type DecodeResult,
  type XdrType,
} from "../types";

export type { DecodeResult, XdrType } from "../types";
import { Network, getNetworkPassphrase } from "../config/stellar";
import { MAX_XDR_DEPTH, MAX_XDR_NODES } from "../constants";
import { ErrorCode } from "../constants";
import { validateXdrStructure } from "../utils/validateXdrInput";

export type XdrType = "transaction" | "operation" | "ledger_key" | "auth_entry";

export interface DecodeResult {
  success: boolean;
  type: XdrType;
  decoded?: unknown;
  error?: string;
  errorCode?: ErrorCode;
}

function normalizeXdrValue(
  value: unknown,
  depth = 0,
  nodeCount = 0,
): { value: unknown; nodeCount: number } {
  if (depth > MAX_XDR_DEPTH) {
    throw new Error(ErrorCode.XDR_DEPTH_EXCEEDED);
  }

  if (nodeCount > MAX_XDR_NODES) {
    throw new Error(ErrorCode.XDR_DEPTH_EXCEEDED);
  }

  const nextDepth = depth + 1;
  const nextNodeCount = nodeCount + 1;

  if (value === null || value === undefined) {
    return { value, nodeCount: nextNodeCount };
  }

  if (typeof value === "string" || typeof value === "number") {
    return { value, nodeCount: nextNodeCount };
  }

  if (typeof value === "bigint") {
    return { value: value.toString(), nodeCount: nextNodeCount };
  }

  if (Buffer.isBuffer(value)) {
    return { value: value.toString("base64"), nodeCount: nextNodeCount };
  }

  if (Array.isArray(value)) {
    const items: unknown[] = [];
    let count = nextNodeCount;
    for (const item of value) {
      const { value: normalized, nodeCount: subCount } = normalizeXdrValue(
        item,
        nextDepth,
        count,
      );
      items.push(normalized);
      count = subCount;
    }
    return { value: items, nodeCount: count };
  }

  if (typeof value === "object" && value !== null) {
    if (
      "_attributes" in value &&
      typeof (value as { _attributes?: unknown })._attributes === "object"
    ) {
      const attributes = (value as { _attributes: Record<string, unknown> })
        ._attributes;
      const result: Record<string, unknown> = {};
      let count = nextNodeCount;
      for (const [key, nestedValue] of Object.entries(attributes)) {
        const { value: normalized, nodeCount: subCount } = normalizeXdrValue(
          nestedValue,
          nextDepth,
          count,
        );
        result[key] = normalized;
        count = subCount;
      }
      return { value: result, nodeCount: count };
    }

    if ("_value" in value) {
      return normalizeXdrValue(
        (value as { _value: unknown })._value,
        nextDepth,
        nextNodeCount,
      );
    }

    if (
      typeof (value as { toXDR?: unknown }).toXDR === "function"
    ) {
      return {
        value: (value as { toXDR: (fmt: string) => string }).toXDR("base64"),
        nodeCount: nextNodeCount,
      };
    }

    if ("name" in value && typeof (value as { name?: unknown }).name === "string") {
      return {
        value: (value as { name: string }).name,
        nodeCount: nextNodeCount,
      };
    }

    const result: Record<string, unknown> = {};
    let count = nextNodeCount;
    for (const [key, nestedValue] of Object.entries(
      value as Record<string, unknown>,
    )) {
      const { value: normalized, nodeCount: subCount } = normalizeXdrValue(
        nestedValue,
        nextDepth,
        count,
      );
      result[key] = normalized;
      count = subCount;
    }
    return { value: result, nodeCount: count };
  }

  return { value, nodeCount: nextNodeCount };
}

/**
 * Serialize an XDR LedgerKey to a plain object by inspecting its arm/value.
 */
function ledgerKeyToJson(key: StellarSdk.xdr.LedgerKey): unknown {
  return { type: key.type, ...(key.value.toJson() as Record<string, unknown>) };
}

/**
 * Decode a base64 XDR string into a human-readable JSON representation.
 * Supports transaction envelopes, individual operations, and ledger keys.
 */
export function decodeXdr(
  xdr: string,
  type: XdrType,
  network: Network = "testnet",
): DecodeResult {
  try {
    let decoded: unknown;
    const networkPassphrase = getNetworkPassphrase(network);

    switch (type) {
      case "transaction": {
        const tx = StellarSdk.TransactionBuilder.fromXDR(
          xdr,
          networkPassphrase,
        );
        const raw = JSON.parse(
          JSON.stringify(tx, (_key, value) =>
            typeof value === "bigint" ? value.toString() : value,
          ),
        ) as Record<string, unknown>;
        // Expose sequence as a top-level property for convenience
        if (raw._sequence !== undefined) {
          raw.sequence = raw._sequence;
        }
        decoded = raw;
        break;
      }

      case "operation": {
        // xdr.Operation.fromXDR returns the raw XDR object; Operation.fromXDRObject gives a plain JS op
        const opXdr = StellarSdk.xdr.Operation.fromXDR(xdr, "base64");
        const op = StellarSdk.Operation.fromXDRObject(opXdr);
        decoded = op;
        break;
      }

      case "ledger_key": {
        const key = StellarSdk.xdr.LedgerKey.fromXDR(xdr, "base64");
        decoded = ledgerKeyToJson(key);
        break;
      }

      case "auth_entry": {
        const entry = StellarSdk.xdr.SorobanAuthorizationEntry.fromXDR(
          xdr,
          "base64",
        );
        const { value: normalized } = normalizeXdrValue(entry);
        decoded = normalized;
        break;
      }

      default:
        return {
          success: false,
          type,
          error: `Unsupported type. Supported types: transaction, operation, ledger_key, auth_entry`,
        };
    }

    const structureCheck = validateXdrStructure(decoded);
    if (!structureCheck.valid) {
      return {
        success: false,
        type,
        error: structureCheck.error,
      };
    }

    return { success: true, type, decoded };
  } catch (err: unknown) {
    const errorCode =
      err instanceof Error && err.message === ErrorCode.XDR_DEPTH_EXCEEDED
        ? ErrorCode.XDR_DEPTH_EXCEEDED
        : undefined;
    const raw = err instanceof Error ? err.message : "Invalid XDR format";
    // Normalize SDK error messages to always contain "Invalid" for consistency
    const message = raw.startsWith("Invalid") ? raw : `Invalid XDR: ${raw}`;
    return { success: false, type, error: message, errorCode };
  }
}
