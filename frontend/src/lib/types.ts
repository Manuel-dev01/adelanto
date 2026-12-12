// Shapes exchanged between the browser and this app's API routes. Plain data:
// amounts travel as decimal strings.

export type NetworkName = "preprod" | "preview" | "mainnet";

/** Public configuration, as /api/config returns it. Holds no secret. */
export type PublicConfig = {
  network: NetworkName;
  networkId: 0 | 1;
  provider: "koios" | "blockfrost";
  settings: {
    seedUtxo: { txHash: string; outputIndex: number };
    authKeyHash: string;
    applyDelay: number;
  };
  /** The test stablecoin: policy id + hex asset name. */
  tusdUnit: string;
  /** Block explorer base URL, e.g. https://preprod.cardanoscan.io */
  explorer: string;
  /** Whether this server holds a demo wallet (test money, a demo pay stream, a demo lender). */
  demo?: boolean;
};

/** Everything that determines one Pay Account (off-chain `AccountParams`). */
export type AccountParamsJson = {
  owner: string;
  seed: { txHash: string; outputIndex: number };
  settingsPolicyId: string;
  settingsTokenName: string;
  vestingHash: string;
};

/** A registered Pay Account. `id` is the account script hash. */
export type AccountRecord = {
  id: string;
  label: string;
  params: AccountParamsJson;
  /** Where the account was opened from: this app, or the ADELANTO_ACCOUNTS env. */
  source: "store" | "env";
  createdAt: number;
  /** The transaction that opened it, when opened in this app. */
  openTxHash?: string;
};

/** Everything that determines one employer treasury (off-chain `TreasuryDeployment`). */
export type TreasuryDeploymentJson = {
  /** The Settings instance holding the treasury's members. */
  settings: {
    seedUtxo: { txHash: string; outputIndex: number };
    authKeyHash: string;
    applyDelay: number;
  };
  seedUtxo: { txHash: string; outputIndex: number };
  /** The employer's key: the wallet's admin and every funded stream's locker. */
  employerKeyHash: string;
  /** Largest fee a treasury spend may pay, in lovelace. */
  maxFee: number;
};

/** A registered treasury. `id` is the wallet script hash. */
export type TreasuryRecord = {
  id: string;
  label: string;
  address: string;
  deployment: TreasuryDeploymentJson;
  /** Created in this app, or listed from the ADELANTO_TREASURIES env. */
  source: "store" | "env";
  createdAt: number;
  /** The transaction that created the wallet, when created in this app. */
  createTxHash?: string;
};

export type AdvanceStatus = "requested" | "offered" | "completed" | "cancelled";

/** An advance request and its hand-off between lender and worker. */
export type AdvanceRecord = {
  id: string;
  accountId: string;
  /** Requested principal, in tUSD units, as a decimal string. */
  principal: string;
  status: AdvanceStatus;
  createdAt: number;
  updatedAt: number;
  /** Set once a lender has built and signed the transaction. */
  offer?: {
    lenderAddress: string;
    txHash: string;
    /** The debt the lien will record (principal + fee), as a decimal string. */
    debt: string;
    offeredAt: number;
  };
  /** Set once the worker has submitted. */
  txHash?: string;
};

/** A lender's partially signed transaction (Mesh `BuiltTxJSON`). */
export type OfferTx = {
  kind: "BuiltTx";
  version: number;
  txHash: string;
  [key: string]: unknown;
};
