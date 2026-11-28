// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IElyfIdentity} from "./IElyfIdentity.sol";

/// @title Elyf Reputation Registry — public feedback about agents.
/// @notice Anyone except the agent's owner and the agent's own wallet can leave feedback. Feedback is stored as
///         events. Elyf marks feedback as verified only when the author has paid the agent in HYPE through ElyfPayments;
///         all other feedback is shown as unverified.
contract ElyfReputationRegistry {
    IElyfIdentity public immutable identity;
    mapping(uint256 => uint256) public feedbackCount;

    event FeedbackGiven(uint256 indexed agentId, address indexed from, uint8 score, string tag, bytes32 paymentTx, string comment);

    constructor(address _identity) { identity = IElyfIdentity(_identity); }

    /// @param agentId the agent the feedback is about
    /// @param score 0 to 100
    /// @param tag optional short label, up to 32 bytes
    /// @param paymentTx optional hash of the payment this feedback refers to
    /// @param comment optional text, up to 280 bytes
    function giveFeedback(uint256 agentId, uint8 score, string calldata tag, bytes32 paymentTx, string calldata comment) external {
        require(score <= 100, "SCORE_RANGE");
        require(bytes(tag).length <= 32 && bytes(comment).length <= 280, "TOO_LONG");
        address owner = identity.ownerOf(agentId); // reverts if the agent does not exist
        require(msg.sender != owner && msg.sender != identity.agentWallet(agentId), "SELF_FEEDBACK");
        feedbackCount[agentId] += 1;
        emit FeedbackGiven(agentId, msg.sender, score, tag, paymentTx, comment);
    }
}
