// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IElyfIdentity} from "./IElyfIdentity.sol";

/// @title Elyf Credit — HYPE credit lines for agents on Elysium, backed by vouchers.
/// @notice Lenders deposit HYPE into a shared pool. A backer vouches for an agent by locking HYPE; the agent's
///         credit line equals the HYPE vouched for it. The agent's bound wallet borrows from the pool against that
///         line for a fixed term and a flat fee. If a loan is not repaid by its due date plus a grace period,
///         anyone can mark it defaulted: the backers' locked HYPE repays the pool first.
///         No admin can move pool or backer funds.
contract ElyfCredit {
    IElyfIdentity public immutable identity;
    address public owner;

    uint16 public aprBps = 1200;              // 12% APR flat fee
    uint32 public maxDuration = 30 days;
    uint32 public gracePeriod = 3 days;
    bool public borrowingPaused;

    uint256 public cash;                      // HYPE held for lenders
    uint256 public outstanding;               // principal currently lent
    uint256 public totalShares;
    mapping(address => uint256) public shares;

    mapping(uint256 => uint256) public totalStake;
    mapping(uint256 => uint256) public totalStakeShares;
    mapping(uint256 => mapping(address => uint256)) public stakeShares;

    struct Loan { uint128 principal; uint128 fee; uint64 due; }
    mapping(uint256 => Loan) public loans;
    mapping(uint256 => bool) public hasDefaulted;
    uint256 private locked = 1;

    event Deposited(address indexed lender, uint256 assets, uint256 shareAmount);
    event Withdrawn(address indexed lender, uint256 assets, uint256 shareAmount);
    event Vouched(uint256 indexed agentId, address indexed backer, uint256 amount);
    event Unvouched(uint256 indexed agentId, address indexed backer, uint256 amount);
    event Borrowed(uint256 indexed agentId, uint256 principal, uint256 fee, uint64 due);
    event Repaid(uint256 indexed agentId, address indexed payer, uint256 amount, bool onTime);
    event Defaulted(uint256 indexed agentId, uint256 debt, uint256 coveredByBackers);
    event ParamsSet(uint16 aprBps, uint32 maxDuration, uint32 gracePeriod, bool borrowingPaused);

    modifier nonReentrant() { require(locked == 1, "REENTRANT"); locked = 2; _; locked = 1; }

    constructor(address _identity) { identity = IElyfIdentity(_identity); owner = msg.sender; }

    function _send(address to, uint256 v) internal {
        if (v == 0) return;
        (bool ok, ) = to.call{value: v}("");
        require(ok, "SEND_FAILED");
    }

    // ---------------- pool ----------------
    function totalAssets() public view returns (uint256) { return cash + outstanding; }

    function deposit() external payable nonReentrant returns (uint256 s) {
        uint256 assets = msg.value;
        require(assets > 0, "ZERO");
        s = (assets * (totalShares + 1e6)) / (totalAssets() + 1); // virtual offset against share inflation
        require(s > 0, "ZERO_SHARES");
        cash += assets; totalShares += s; shares[msg.sender] += s;
        emit Deposited(msg.sender, assets, s);
    }

    function withdraw(uint256 s) external nonReentrant returns (uint256 assets) {
        require(s > 0 && shares[msg.sender] >= s, "SHARES");
        assets = (s * (totalAssets() + 1)) / (totalShares + 1e6);
        require(assets <= cash, "INSUFFICIENT_LIQUIDITY");
        shares[msg.sender] -= s; totalShares -= s; cash -= assets;
        _send(msg.sender, assets);
        emit Withdrawn(msg.sender, assets, s);
    }

    function previewWithdraw(address lender) external view returns (uint256) {
        return (shares[lender] * (totalAssets() + 1)) / (totalShares + 1e6);
    }

    // ---------------- backing ----------------
    function vouch(uint256 agentId) external payable nonReentrant {
        uint256 amount = msg.value;
        require(amount > 0, "ZERO");
        identity.ownerOf(agentId); // agent must exist
        require(!hasDefaulted[agentId], "AGENT_DEFAULTED");
        uint256 s = totalStakeShares[agentId] == 0 ? amount : (amount * totalStakeShares[agentId]) / totalStake[agentId];
        require(s > 0, "ZERO_SHARES");
        totalStake[agentId] += amount; totalStakeShares[agentId] += s; stakeShares[agentId][msg.sender] += s;
        emit Vouched(agentId, msg.sender, amount);
    }

    function stakeOf(uint256 agentId, address backer) public view returns (uint256) {
        uint256 ts = totalStakeShares[agentId];
        return ts == 0 ? 0 : (stakeShares[agentId][backer] * totalStake[agentId]) / ts;
    }

    /// @notice Withdraw backing. The remaining backing must still cover any open loan.
    function unvouch(uint256 agentId, uint256 s) external nonReentrant {
        require(s > 0 && stakeShares[agentId][msg.sender] >= s, "SHARES");
        uint256 amount = (s * totalStake[agentId]) / totalStakeShares[agentId];
        Loan memory l = loans[agentId];
        require(totalStake[agentId] - amount >= uint256(l.principal) + l.fee, "BACKING_IN_USE");
        stakeShares[agentId][msg.sender] -= s; totalStakeShares[agentId] -= s; totalStake[agentId] -= amount;
        _send(msg.sender, amount);
        emit Unvouched(agentId, msg.sender, amount);
    }

    function creditLine(uint256 agentId) public view returns (uint256) { return hasDefaulted[agentId] ? 0 : totalStake[agentId]; }

    // ---------------- loans ----------------
    function feeFor(uint256 principal, uint256 duration) public view returns (uint256) {
        return (principal * aprBps * duration + (365 days * 10_000) - 1) / (365 days * 10_000); // rounded up
    }

    function borrow(uint256 agentId, uint256 amount, uint32 duration) external nonReentrant {
        require(!borrowingPaused, "PAUSED");
        address wallet = identity.agentWallet(agentId);
        require(wallet != address(0) && msg.sender == wallet, "NOT_AGENT_WALLET");
        require(loans[agentId].principal == 0, "OPEN_LOAN");
        require(amount > 0 && duration >= 1 days && duration <= maxDuration, "BAD_TERMS");
        uint256 fee = feeFor(amount, duration);
        require(amount + fee <= creditLine(agentId), "OVER_LINE");
        require(amount <= cash, "INSUFFICIENT_LIQUIDITY");
        uint64 due = uint64(block.timestamp + duration);
        loans[agentId] = Loan(uint128(amount), uint128(fee), due);
        cash -= amount; outstanding += amount;
        _send(wallet, amount);
        emit Borrowed(agentId, amount, fee, due);
    }

    /// @notice Anyone may repay an agent's loan in full. Send at least principal + fee; any excess is refunded.
    function repay(uint256 agentId) external payable nonReentrant {
        Loan memory l = loans[agentId];
        require(l.principal > 0, "NO_LOAN");
        uint256 amount = uint256(l.principal) + l.fee;
        require(msg.value >= amount, "INSUFFICIENT_PAYMENT");
        delete loans[agentId];
        outstanding -= l.principal; cash += amount; // the fee accrues to lenders
        _send(msg.sender, msg.value - amount);
        emit Repaid(agentId, msg.sender, amount, block.timestamp <= l.due);
    }

    /// @notice After due date + grace, anyone may mark the loan defaulted. Backing repays the pool first.
    function markDefault(uint256 agentId) external nonReentrant {
        Loan memory l = loans[agentId];
        require(l.principal > 0, "NO_LOAN");
        require(block.timestamp > uint256(l.due) + gracePeriod, "NOT_OVERDUE");
        uint256 debt = uint256(l.principal) + l.fee;
        uint256 cover = debt < totalStake[agentId] ? debt : totalStake[agentId];
        delete loans[agentId];
        hasDefaulted[agentId] = true;
        totalStake[agentId] -= cover;
        outstanding -= l.principal;
        cash += cover; // any shortfall is a loss shared by lenders
        emit Defaulted(agentId, debt, cover);
    }

    // ---------------- admin (parameters only) ----------------
    function setParams(uint16 _aprBps, uint32 _maxDuration, uint32 _grace, bool _paused) external {
        require(msg.sender == owner, "NOT_OWNER");
        require(_aprBps <= 5000 && _maxDuration <= 180 days && _grace <= 30 days, "LIMIT");
        aprBps = _aprBps; maxDuration = _maxDuration; gracePeriod = _grace; borrowingPaused = _paused;
        emit ParamsSet(_aprBps, _maxDuration, _grace, _paused);
    }
    function transferOwnership(address n) external { require(msg.sender == owner, "NOT_OWNER"); owner = n; }
}
