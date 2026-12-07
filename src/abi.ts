import { parseAbi } from "viem";

export const priceFeedAbi = parseAbi([
  "function fetchPrice() view returns (uint256)",
  "function oracle() view returns (address)",
]);

export const oracleAbi = parseAbi([
  "function price() view returns (int256)",
  "function frozenAt() view returns (uint256)",
  "function decimals() view returns (uint8)",
  "function latestRoundData() view returns (uint80, int256, uint256, uint256, uint80)",
]);

export const troveManagerAbi = parseAbi([
  "function MCR() view returns (uint256)",
  "function MUSD_GAS_COMPENSATION() view returns (uint256)",
  "function getTroveOwnersCount() view returns (uint256)",
  "function getTroveFromTroveOwnersArray(uint256 index) view returns (address)",
  "function getTroveStatus(address borrower) view returns (uint8)",
  "function getCurrentICR(address borrower, uint256 price) view returns (uint256)",
  "function getEntireDebtAndColl(address borrower) view returns (uint256 coll, uint256 principal, uint256 interest, uint256 pendingColl, uint256 pendingPrincipal, uint256 pendingInterest)",
  "function getTroveInterestRate(address borrower) view returns (uint16)",
  "function getEntireSystemColl() view returns (uint256)",
  "function getEntireSystemDebt() view returns (uint256)",
  "function getTCR(uint256 price) view returns (uint256)",
  "function liquidate(address borrower)",
  "function batchLiquidateTroves(address[] troveArray)",
  "event TroveLiquidated(address indexed _borrower, uint256 _debt, uint256 _coll, uint8 operation)",
  "event Liquidation(uint256 _liquidatedPrincipal, uint256 _liquidatedInterest, uint256 _liquidatedColl, uint256 _collGasCompensation, uint256 _gasCompensation)",
]);

export const borrowerOperationsAbi = parseAbi([
  "function minNetDebt() view returns (uint256)",
  "function getBorrowingFee(uint256 debt) view returns (uint256)",
  "function openTrove(uint256 debtAmount, address upperHint, address lowerHint) payable",
  "function addColl(address upperHint, address lowerHint) payable",
  "function repayMUSD(uint256 amount, address upperHint, address lowerHint)",
  "function closeTrove()",
]);

export const stabilityPoolAbi = parseAbi([
  "function getTotalMUSDDeposits() view returns (uint256)",
  "function getCollateralBalance() view returns (uint256)",
]);

export const musdAbi = parseAbi([
  "function balanceOf(address account) view returns (uint256)",
  "function totalSupply() view returns (uint256)",
  "function mintList(address) view returns (bool)",
  "function mint(address account, uint256 amount)",
  "function transfer(address to, uint256 amount) returns (bool)",
]);
