import type { Address } from "viem";

export type NetworkName = "mainnet" | "testnet";

export interface MezoNetwork {
  name: NetworkName;
  label: string;
  chainId: number;
  /** Public RPC used as the source of the local copy. */
  rpcUrl: string;
  explorer: string;
  /** MUSD contracts, from mezo-org/musd `solidity/artifacts/deployments`. */
  contracts: {
    troveManager: Address;
    borrowerOperations: Address;
    priceFeed: Address;
    stabilityPool: Address;
    sortedTroves: Address;
    hintHelpers: Address;
    interestRateManager: Address;
    activePool: Address;
    musd: Address;
  };
}

/**
 * Mezo's built-in BTC/USD price source. The chain itself answers at this
 * address, on mainnet and testnet alike, which is why it stops working on a fork.
 */
export const ORACLE_ADDRESS: Address = "0x7b7c000000000000000000000000000000000015";

export const NETWORKS: Record<NetworkName, MezoNetwork> = {
  mainnet: {
    name: "mainnet",
    label: "Mezo mainnet",
    chainId: 31612,
    rpcUrl: "https://rpc-http.mezo.boar.network",
    explorer: "https://explorer.mezo.org",
    contracts: {
      troveManager: "0x94AfB503dBca74aC3E4929BACEeDfCe19B93c193",
      borrowerOperations: "0x44b1bac67dDA612a41a58AAf779143B181dEe031",
      priceFeed: "0xc5aC5A8892230E0A3e1c473881A2de7353fFcA88",
      stabilityPool: "0x73245Eff485aB3AAc1158B3c4d8f4b23797B0e32",
      sortedTroves: "0x8C5DB4C62BF29c1C4564390d10c20a47E0b2749f",
      hintHelpers: "0xD267b3bE2514375A075fd03C3D9CBa6b95317DC3",
      interestRateManager: "0x4a453700d157717Fe02fB62E7700ED7845048285",
      activePool: "0x3012C2fE1240e3754E5C200A0946bb0E07474876",
      musd: "0xdD468A1DDc392dcdbEf6db6e34E89AA338F9F186",
    },
  },
  testnet: {
    name: "testnet",
    label: "Mezo testnet (matsnet)",
    chainId: 31611,
    rpcUrl: "https://rpc.test.mezo.org",
    explorer: "https://explorer.test.mezo.org",
    contracts: {
      troveManager: "0xE47c80e8c23f6B4A1aE41c34837a0599D5D16bb0",
      borrowerOperations: "0xCdF7028ceAB81fA0C6971208e83fa7872994beE5",
      priceFeed: "0x86bCF0841622a5dAC14A313a15f96A95421b9366",
      stabilityPool: "0x1CCA7E410eE41739792eA0A24e00349Dd247680e",
      sortedTroves: "0x722E4D24FD6Ff8b0AC679450F3D91294607268fA",
      hintHelpers: "0x4e4cBA3779d56386ED43631b4dCD6d8EacEcBCF6",
      interestRateManager: "0xD4D6c36A592A2c5e86035A6bca1d57747a567f37",
      activePool: "0x143A063F62340DA3A8bEA1C5642d18C6D0F7FF51",
      musd: "0x118917a40FAF1CD7a13dB0Ef56C86De7973Ac503",
    },
  },
};

export function networkByChainId(chainId: number): MezoNetwork | undefined {
  return Object.values(NETWORKS).find((n) => n.chainId === chainId);
}

export function networkByName(name: string): MezoNetwork {
  const key = name === "matsnet" ? "testnet" : name;
  const network = NETWORKS[key as NetworkName];
  if (!network) throw new Error(`Unknown network "${name}". Use "mainnet" or "testnet".`);
  return network;
}
