import * as StellarSdk from "@stellar/stellar-sdk";

import * as stellarConfig from "../../config/stellar";
import {
  sacFootprint,
  sacInstanceEntry,
  TEST_ACCOUNT,
} from "../../tests/fixtures/footprints";
import {
  extractFootprint,
  calculateFootprintStats,
} from "../footprintExtractor";
import * as footprintParser from "../footprintParser";

jest.mock("../../config/stellar", () => ({
  ...jest.requireActual("../../config/stellar"),
  getRpcServer: jest.fn(),
  getNetworkConfig: jest.fn((network: string) => ({
    networkPassphrase:
      network === "mainnet"
        ? StellarSdk.Networks.PUBLIC
        : StellarSdk.Networks.TESTNET,
  })),
}));

const mockedGetRpcServer = stellarConfig.getRpcServer as jest.MockedFunction<
  typeof stellarConfig.getRpcServer
>;

const CONTRACT_DATA_XDR =
  "AAAABgAAAAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQAAABQAAAAB";
const ACCOUNT_XDR = "AAAAAAAAAADguR/+6XokT71S6q9MqmMlG4l/aNbaHXc9W5sm6FD/1w==";

describe("extractFootprint", () => {
  const mockServer = {} as StellarSdk.rpc.Server;

  beforeEach(() => {
    jest.clearAllMocks();
    mockedGetRpcServer.mockReturnValue(mockServer);
  });

  it("throws when simulation response is missing transactionData", async () => {
    const malformedResponse = {
      id: "sim-missing",
      latestLedger: 100,
    } as unknown as StellarSdk.rpc.Api.SimulateTransactionSuccessResponse;

    await expect(
      extractFootprint(malformedResponse, "testnet"),
    ).rejects.toThrow("Simulation succeeded but transactionData is missing");
  });

  it("extracts raw/parsed footprint, optimizes duplicates, and detects contract type", async () => {
    const detectSpy = jest
      .spyOn(footprintParser, "detectTokenContract")
      .mockResolvedValue("sac");

    const contractKey = StellarSdk.xdr.LedgerKey.fromXDR(
      CONTRACT_DATA_XDR,
      "base64",
    );
    const accountKey = StellarSdk.xdr.LedgerKey.fromXDR(ACCOUNT_XDR, "base64");

    const sorobanData = new StellarSdk.SorobanDataBuilder()
      .setReadOnly([accountKey, contractKey])
      .setReadWrite([contractKey]);

    const response = {
      id: "sim-ok",
      latestLedger: 500,
      transactionData: sorobanData,
      minResourceFee: "100",
      events: [],
    } as unknown as StellarSdk.rpc.Api.SimulateTransactionSuccessResponse;

    const extracted = await extractFootprint(response, "testnet");

    expect(extracted.rawFootprint.readOnly).toEqual([
      ACCOUNT_XDR,
      CONTRACT_DATA_XDR,
    ]);
    expect(extracted.rawFootprint.readWrite).toEqual([CONTRACT_DATA_XDR]);
    expect(extracted.parsedFootprint.readOnly).toHaveLength(2);
    expect(extracted.parsedFootprint.readWrite).toHaveLength(1);
    expect(extracted.optimizationResult.optimized).toBe(true);
    expect(extracted.optimizationResult.readOnly).toHaveLength(1);
    expect(extracted.contracts).toEqual(["01".repeat(32)]);
    expect(extracted.contractType).toBe("sac");
    expect(detectSpy).toHaveBeenCalledWith(
      "01".repeat(32),
      mockServer,
      StellarSdk.Networks.TESTNET,
    );

    detectSpy.mockRestore();
  });

  it("skips token detection and returns unknown when no contract keys exist", async () => {
    const detectSpy = jest.spyOn(footprintParser, "detectTokenContract");
    const accountKey = StellarSdk.xdr.LedgerKey.fromXDR(ACCOUNT_XDR, "base64");
    const sorobanData = new StellarSdk.SorobanDataBuilder().setReadOnly([
      accountKey,
    ]);

    const response = {
      id: "sim-account-only",
      latestLedger: 500,
      transactionData: sorobanData,
      minResourceFee: "100",
      events: [],
    } as unknown as StellarSdk.rpc.Api.SimulateTransactionSuccessResponse;

    const extracted = await extractFootprint(response, "mainnet");

    expect(extracted.contracts).toEqual([]);
    expect(extracted.contractType).toBe("unknown");
    expect(detectSpy).not.toHaveBeenCalled();

    detectSpy.mockRestore();
  });
});

describe("serialized footprint sizes", () => {
  const code = "AAAABwICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIC";

  it("counts fixed Stellar XDR fixtures including vector prefixes", () => {
    // ContractCode: uint32 discriminator + 32-byte hash = 36 bytes.
    // ContractData instance: discriminator + ScAddress + ScVal + durability = 48.
    const stats = calculateFootprintStats([code], [CONTRACT_DATA_XDR]);
    expect(stats).toMatchObject({
      readOnlyCount: 1,
      readWriteCount: 1,
      totalEntries: 2,
      readOnlySizeBytes: 40,
      readWriteSizeBytes: 52,
      estimatedSizeBytes: 92,
    });
    const expected = "AAAAAQ=="; // one-element vector prefix
    const bytes = Buffer.concat([
      Buffer.from(expected, "base64"),
      Buffer.from(code, "base64"),
      Buffer.from(expected, "base64"),
      Buffer.from(CONTRACT_DATA_XDR, "base64"),
    ]);
    expect(StellarSdk.xdr.LedgerFootprint.fromXDR(bytes).toXDR()).toEqual(
      bytes,
    );
    expect(stats.estimatedSizeBytes).toBe(bytes.length);
  });

  it("counts both empty vectors as eight bytes", () => {
    expect(calculateFootprintStats([], [])).toMatchObject({
      readOnlySizeBytes: 4,
      readWriteSizeBytes: 4,
      estimatedSizeBytes: 8,
    });
  });

  it("includes variable ScVal padding and duplicates in wire sizes", () => {
    const key = StellarSdk.xdr.LedgerKey.contractData(
      new StellarSdk.xdr.LedgerKeyContractData({
        contract: StellarSdk.Address.contract(
          Buffer.alloc(32, 1),
        ).toScAddress(),
        key: StellarSdk.xdr.ScVal.scvSymbol("abcde"),
        durability: StellarSdk.xdr.ContractDataDurability.persistent,
      }),
    ).toXDR("base64");
    expect(calculateFootprintStats([key, key], [])).toMatchObject({
      readOnlySizeBytes: 124,
      readWriteSizeBytes: 4,
      estimatedSizeBytes: 128,
    });
  });

  it("rejects malformed keys instead of reporting a misleading size", () => {
    expect(() => calculateFootprintStats(["invalid"], [])).toThrow();
  });
});

describe("extractFootprint mainnet SAC accuracy (#265)", () => {
  const asset = new StellarSdk.Asset("USDC", TEST_ACCOUNT);

  // Build a SAC footprint using the mainnet passphrase so contractId differs
  // from the testnet fixture used elsewhere.
  function mainnetSacFootprint() {
    const contractId = asset.contractId(StellarSdk.Networks.PUBLIC);
    const instance = StellarSdk.xdr.LedgerKey.contractData(
      new StellarSdk.xdr.LedgerKeyContractData({
        contract: StellarSdk.Address.fromString(contractId).toScAddress(),
        key: StellarSdk.xdr.ScVal.scvLedgerKeyContractInstance(),
        durability: StellarSdk.xdr.ContractDataDurability.persistent,
      }),
    );
    const accountId = StellarSdk.xdr.PublicKey.publicKeyTypeEd25519(
      StellarSdk.StrKey.decodeEd25519PublicKey(TEST_ACCOUNT),
    );
    const trustline = StellarSdk.xdr.LedgerKey.trustline(
      new StellarSdk.xdr.LedgerKeyTrustLine({
        accountId,
        asset: asset.toTrustLineXDRObject(),
      }),
    );
    return new StellarSdk.SorobanDataBuilder()
      .setReadOnly([instance])
      .setReadWrite([trustline]);
  }

  it("footprintStats.isSAC === true on mainnet and estimatedSizeBytes === LedgerFootprint.toXDR().length", async () => {
    const sorobanData = mainnetSacFootprint();
    const builtFootprint = sorobanData.build().resources.footprint;
    const readOnlyKeys = builtFootprint.readOnly;
    const readWriteKeys = builtFootprint.readWrite;

    const response = {
      id: "sim-mainnet-sac",
      latestLedger: 1000,
      transactionData: sorobanData,
      minResourceFee: "200",
      events: [],
    } as unknown as StellarSdk.rpc.Api.SimulateTransactionSuccessResponse;

    // Provide a mock server that returns the SAC instance entry for the
    // mainnet USDC contract so detectSacContracts can confirm isSAC.
    const instanceEntryData = StellarSdk.xdr.LedgerEntryData.contractData(
      new StellarSdk.xdr.ContractDataEntry({
        ext: StellarSdk.xdr.ExtensionPoint.v0(),
        contract: StellarSdk.Address.fromString(
          asset.contractId(StellarSdk.Networks.PUBLIC),
        ).toScAddress(),
        key: StellarSdk.xdr.ScVal.scvLedgerKeyContractInstance(),
        durability: StellarSdk.xdr.ContractDataDurability.persistent,
        val: StellarSdk.xdr.ScVal.scvContractInstance(
          new StellarSdk.xdr.ScContractInstance({
            executable:
              StellarSdk.xdr.ContractExecutable.contractExecutableStellarAsset(),
            storage: [
              new StellarSdk.xdr.ScMapEntry({
                key: StellarSdk.xdr.ScVal.scvVec([
                  StellarSdk.xdr.ScVal.scvSymbol("AssetInfo"),
                ]),
                val: StellarSdk.xdr.ScVal.scvVec([
                  StellarSdk.xdr.ScVal.scvSymbol("AlphaNum4"),
                  StellarSdk.xdr.ScVal.scvMap([
                    new StellarSdk.xdr.ScMapEntry({
                      key: StellarSdk.xdr.ScVal.scvSymbol("asset_code"),
                      val: StellarSdk.xdr.ScVal.scvString(asset.getCode()),
                    }),
                    new StellarSdk.xdr.ScMapEntry({
                      key: StellarSdk.xdr.ScVal.scvSymbol("issuer"),
                      val: StellarSdk.xdr.ScVal.scvBytes(
                        StellarSdk.StrKey.decodeEd25519PublicKey(TEST_ACCOUNT),
                      ),
                    }),
                  ]),
                ]),
              }),
            ],
          }),
        ),
      }),
    );

    const mockServer = {
      getLedgerEntries: jest
        .fn()
        .mockResolvedValue({ entries: [{ val: instanceEntryData }] }),
    } as unknown as StellarSdk.rpc.Server;

    (
      stellarConfig.getRpcServer as jest.MockedFunction<
        typeof stellarConfig.getRpcServer
      >
    ).mockReturnValue(mockServer);

    const extracted = await extractFootprint(response, "mainnet");

    // isSAC must be true when the mainnet passphrase is used
    expect(extracted.isSAC).toBe(true);
    expect(extracted.footprintStats.isSAC).toBe(true);

    // estimatedSizeBytes must equal the exact LedgerFootprint wire size
    const expectedWireSize = new StellarSdk.xdr.LedgerFootprint({
      readOnly: readOnlyKeys,
      readWrite: readWriteKeys,
    }).toXDR().length;
    expect(extracted.footprintStats.estimatedSizeBytes).toBe(expectedWireSize);
  });
});
