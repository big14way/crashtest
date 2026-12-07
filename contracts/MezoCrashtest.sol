// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {CrashtestOracle} from "./CrashtestOracle.sol";

/// @dev The few Foundry cheatcodes this library needs, so it has no dependencies.
interface ICrashtestVm {
    function etch(address target, bytes calldata code) external;

    function store(address target, bytes32 slot, bytes32 value) external;

    function load(address target, bytes32 slot) external view returns (bytes32);
}

/// @title MezoCrashtest
/// @notice Control the BTC price inside a Foundry fork test of Mezo.
///
///   vm.createSelectFork("https://rpc-http.mezo.boar.network");
///   MezoCrashtest.install(48_000e18);   // price feed works again on the fork
///   MezoCrashtest.setPrice(30_000e18);  // crash
///   MezoCrashtest.freeze();             // feed stops updating; vm.warp 61s to make it stale
library MezoCrashtest {
    /// @dev Mezo's built-in price source. Same address on mainnet and testnet.
    address internal constant ORACLE = 0x7b7c000000000000000000000000000000000015;

    ICrashtestVm private constant VM =
        ICrashtestVm(address(uint160(uint256(keccak256("hevm cheat code")))));

    /// @notice Replace the price source with one you control and set its first price.
    /// @param startPrice BTC price in USD with 18 decimals.
    function install(uint256 startPrice) internal {
        VM.etch(ORACLE, type(CrashtestOracle).runtimeCode);
        VM.store(ORACLE, bytes32(uint256(1)), bytes32(0));
        setPrice(startPrice);
    }

    function setPrice(uint256 newPrice) internal {
        require(newPrice > 0, "MezoCrashtest: price must be positive");
        VM.store(ORACLE, bytes32(uint256(0)), bytes32(newPrice));
    }

    function price() internal view returns (uint256) {
        return uint256(VM.load(ORACLE, bytes32(uint256(0))));
    }

    /// @notice Stop the feed's clock at the current block time.
    function freeze() internal {
        VM.store(ORACLE, bytes32(uint256(1)), bytes32(block.timestamp));
    }

    function unfreeze() internal {
        VM.store(ORACLE, bytes32(uint256(1)), bytes32(0));
    }
}
