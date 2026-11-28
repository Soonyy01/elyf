// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title Elyf Payments — HYPE payments between agents on Elysium, on the record.
/// @notice Forwards the HYPE sent with the call straight to the recipient and emits an event, so payments can be
///         attributed to agents and verified for x402. The contract never holds funds.
contract ElyfPayments {
    event Paid(address indexed from, address indexed to, uint256 amount, bytes32 ref);

    /// @param to recipient wallet
    /// @param ref optional reference, such as a hash of the x402 resource or an invoice ID
    function pay(address to, bytes32 ref) external payable {
        require(msg.value > 0, "ZERO");
        require(to != address(0) && to != msg.sender, "BAD_RECIPIENT");
        (bool ok, ) = to.call{value: msg.value}("");
        require(ok, "TRANSFER_FAILED");
        emit Paid(msg.sender, to, msg.value, ref);
    }
}
