// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @title CrashtestOracle
/// @notice Stand-in for Mezo's built-in BTC/USD price source on a local fork.
///
/// On Mezo the price lives at 0x7b7c000000000000000000000000000000000015 and is
/// served by the chain itself, so it stops answering on a fork. Crashtest places
/// this contract's code at the same address. Every Mezo contract that reads the
/// price (MUSD's PriceFeed included) keeps working without any change, and the
/// price becomes a value you set.
///
/// Storage layout is part of the interface: tools write the slots directly.
///   slot 0: price, 18 decimals
///   slot 1: frozenAt, 0 while the feed is live
contract CrashtestOracle {
    int256 public price;
    uint256 public frozenAt;

    event PriceSet(int256 price);
    event Frozen(uint256 at);
    event Unfrozen();

    function setPrice(int256 newPrice) external {
        require(newPrice > 0, "CrashtestOracle: price must be positive");
        price = newPrice;
        emit PriceSet(newPrice);
    }

    /// @notice Stop the feed's clock. After 60 seconds MUSD's PriceFeed treats it as stale.
    function freeze() external {
        frozenAt = block.timestamp;
        emit Frozen(block.timestamp);
    }

    function unfreeze() external {
        frozenAt = 0;
        emit Unfrozen();
    }

    function decimals() external pure returns (uint8) {
        return 18;
    }

    function description() external pure returns (string memory) {
        return "BTC / USD (Crashtest)";
    }

    function version() external pure returns (uint256) {
        return 1;
    }

    function latestRoundData()
        external
        view
        returns (
            uint80 roundId,
            int256 answer,
            uint256 startedAt,
            uint256 updatedAt,
            uint80 answeredInRound
        )
    {
        uint256 at = frozenAt == 0 ? block.timestamp : frozenAt;
        return (uint80(block.number), price, at, at, 0);
    }
}
