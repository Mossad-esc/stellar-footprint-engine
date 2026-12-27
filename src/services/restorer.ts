import * as StellarSdk from "@stellar/stellar-sdk";

import { Network, getNetworkConfig, getRpcServer } from "../config/stellar";
import { HTTP_STATUS } from "../constants";
import { fetchRecommendedInclusionFee } from "./feeEstimator";
import { AppError } from "../utils/AppError";
import { rpcCircuitBreaker } from "../utils/circuitBreaker";
import { withRetry } from "../utils/retry";
import { sanitizeRpcError } from "../utils/rpcErrorSanitizer";

export interface RestoreResult {
  needsRestore: boolean;
  restoreXdr?: string;
  fee?: string;
  resourceFee?: string;
}

/** Accept parsed SDK preambles and raw preambles attached to restoration errors. */
export function getRestorePreamble(
  response:
    | StellarSdk.rpc.Api.SimulateTransactionResponse
    | StellarSdk.rpc.Api.RawSimulateTransactionResponse,
):
  | {
      transactionData: StellarSdk.xdr.SorobanTransactionData;
      minResourceFee: bigint;
    }
  | undefined {
  if (!("restorePreamble" in response) || !response.restorePreamble)
    return undefined;
  const preamble = response.restorePreamble;
  const data =
    typeof preamble.transactionData === "string"
      ? new StellarSdk.SorobanDataBuilder(preamble.transactionData).build()
      : preamble.transactionData.build();
  const minimum = BigInt(preamble.minResourceFee);
  const encoded = BigInt(data.resourceFee.toString());
  if (minimum < 0n || encoded < 0n)
    throw new Error("Invalid restoration resource fee");
  const minResourceFee = minimum > encoded ? minimum : encoded;
  Object.assign(data, {
    resourceFee: StellarSdk.xdr.Int64.fromString(minResourceFee.toString()),
  });
  return { transactionData: data, minResourceFee };
}

/** Resolve the base account ID for a muxed (M...) or plain (G...) source account. */
function resolveBaseAccountId(sourceAccount: string): string {
  if (sourceAccount.startsWith("M")) {
    try {
      return StellarSdk.MuxedAccount.fromAddress(sourceAccount, "0")
        .baseAccount()
        .accountId();
    } catch {
      return sourceAccount;
    }
  }
  return sourceAccount;
}

export async function buildRestoreTransaction(
  xdr: string,
  network: Network = "testnet",
): Promise<RestoreResult> {
  const server = getRpcServer(network);
  const { networkPassphrase } = getNetworkConfig(network);

  const tx = StellarSdk.TransactionBuilder.fromXDR(xdr, networkPassphrase);
  const inner =
    tx instanceof StellarSdk.FeeBumpTransaction ? tx.innerTransaction : tx;
  // Use the public simulateTransaction method (not the private _simulateTransaction),
  // wrapped with retry and the per-network circuit breaker.
  const response = await withRetry(() =>
    rpcCircuitBreaker
      .get(network)
      .call(() => server.simulateTransaction(inner)),
  );
  const preamble = getRestorePreamble(response);

  if (!preamble) {
    if ("error" in response && response.error) {
      throw new AppError(
        sanitizeRpcError(response.error).message,
        HTTP_STATUS.UNPROCESSABLE_ENTITY,
      );
    }
    return { needsRestore: false };
  }

  const sourceAccount =
    "innerTransaction" in tx ? tx.innerTransaction.source : tx.source;
  const baseAccountId = resolveBaseAccountId(sourceAccount);
  const account = await withRetry(() =>
    rpcCircuitBreaker.get(network).call(() => server.getAccount(baseAccountId)),
  );
  // Fetch the live recommended inclusion fee (p50) instead of hardcoding BASE_FEE.
  const inclusionFee = await fetchRecommendedInclusionFee(network);
  const fee = (inclusionFee + preamble.minResourceFee).toString();
  const restoreTx = new StellarSdk.TransactionBuilder(account, {
    // TransactionBuilder adds SorobanTransactionData.resourceFee automatically.
    fee: inclusionFee.toString(),
    networkPassphrase,
  })
    .setSorobanData(preamble.transactionData)
    .addOperation(StellarSdk.Operation.restoreFootprint({}))
    .setTimeout(30)
    .build();

  return {
    needsRestore: true,
    restoreXdr: restoreTx.toXDR(),
    fee,
    resourceFee: preamble.minResourceFee.toString(),
  };
}
