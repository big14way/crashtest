// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {MezoCrashtest} from "../MezoCrashtest.sol";

interface Vm {
    function createSelectFork(string calldata url) external returns (uint256);

    function envOr(string calldata name, string calldata defaultValue) external view returns (string memory);

    function deal(address who, uint256 newBalance) external;

    function prank(address sender) external;

    function warp(uint256 timestamp) external;

    function expectRevert(bytes calldata message) external;
}

interface IPriceFeed {
    function fetchPrice() external view returns (uint256);
}

interface ITroveManager {
    function getCurrentICR(address borrower, uint256 price) external view returns (uint256);

    function getTroveStatus(address borrower) external view returns (uint8);

    function liquidate(address borrower) external;

    function MCR() external view returns (uint256);
}

interface IBorrowerOperations {
    function openTrove(uint256 debtAmount, address upperHint, address lowerHint) external payable;
}

/// @notice A real MUSD liquidation on a fork of Mezo mainnet, driven by MezoCrashtest.
/// Run: forge test -vv   (set MEZO_RPC to use another RPC)
contract LiquidationTest {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    // Mezo mainnet, from mezo-org/musd deployments.
    IPriceFeed private constant PRICE_FEED = IPriceFeed(0xc5aC5A8892230E0A3e1c473881A2de7353fFcA88);
    ITroveManager private constant TROVE_MANAGER = ITroveManager(0x94AfB503dBca74aC3E4929BACEeDfCe19B93c193);
    IBorrowerOperations private constant BORROWER_OPERATIONS =
        IBorrowerOperations(0x44b1bac67dDA612a41a58AAf779143B181dEe031);

    address private constant ALICE = address(0xA11CE);
    address private constant ANCHOR = address(0xA9C402);
    // Whoever liquidates is paid a share of the collateral in BTC, so it must be able to receive BTC.
    address private constant KEEPER = address(0x4EE9E4);

    uint8 private constant STATUS_ACTIVE = 1;
    uint8 private constant STATUS_CLOSED_BY_LIQUIDATION = 3;

    function setUp() public {
        vm.createSelectFork(vm.envOr("MEZO_RPC", string("https://rpc-http.mezo.boar.network")));
        MezoCrashtest.install(48_000e18);

        // The protocol never liquidates the last loan, so keep one very safe loan open.
        vm.deal(ANCHOR, 20 ether);
        vm.prank(ANCHOR);
        BORROWER_OPERATIONS.openTrove{value: 10 ether}(2_000e18, address(0), address(0));

        // Alice borrows 10,000 MUSD against 0.3 BTC: about 140% at $48,000.
        vm.deal(ALICE, 1 ether);
        vm.prank(ALICE);
        BORROWER_OPERATIONS.openTrove{value: 0.3 ether}(10_000e18, address(0), address(0));
    }

    function test_PriceFeedFollowsTheDial() public {
        require(PRICE_FEED.fetchPrice() == 48_000e18, "feed should read the installed price");
        MezoCrashtest.setPrice(30_000e18);
        require(PRICE_FEED.fetchPrice() == 30_000e18, "feed should read the new price");
    }

    function test_LoanIsLiquidatedAfterTheCrash() public {
        uint256 mcr = TROVE_MANAGER.MCR();
        require(TROVE_MANAGER.getCurrentICR(ALICE, 48_000e18) > mcr, "loan starts safe");

        MezoCrashtest.setPrice(30_000e18);
        require(TROVE_MANAGER.getCurrentICR(ALICE, 30_000e18) < mcr, "loan is under the minimum");

        vm.prank(KEEPER);
        TROVE_MANAGER.liquidate(ALICE);
        require(TROVE_MANAGER.getTroveStatus(ALICE) == STATUS_CLOSED_BY_LIQUIDATION, "loan was liquidated");
        require(KEEPER.balance > 0, "keeper was paid in BTC");
        require(TROVE_MANAGER.getTroveStatus(ANCHOR) == STATUS_ACTIVE, "anchor loan is untouched");
    }

    function test_SafeLoanCannotBeLiquidated() public {
        vm.expectRevert(bytes("TroveManager: nothing to liquidate"));
        TROVE_MANAGER.liquidate(ALICE);
    }

    function test_FrozenFeedGoesStaleAfterSixtySeconds() public {
        MezoCrashtest.freeze();
        vm.warp(block.timestamp + 61);
        vm.expectRevert(bytes("PriceFeed: Oracle is stale."));
        PRICE_FEED.fetchPrice();

        MezoCrashtest.unfreeze();
        require(PRICE_FEED.fetchPrice() == 48_000e18, "feed is live again");
    }
}
