// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice The part of ElyfIdentityRegistry that the other Elyf contracts read.
interface IElyfIdentity {
    function ownerOf(uint256 id) external view returns (address);
    function agentWallet(uint256 id) external view returns (address);
}
