// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

// Self-contained Foundry tests (no forge-std needed). Run from the project root:  forge test -vv
import {ElyfIdentityRegistry} from "../ElyfIdentityRegistry.sol";
import {ElyfReputationRegistry} from "../ElyfReputationRegistry.sol";
import {ElyfCredit} from "../ElyfCredit.sol";
import {ElyfPayments} from "../ElyfPayments.sol";

interface Vm {
    function prank(address) external;
    function startPrank(address) external;
    function stopPrank() external;
    function deal(address, uint256) external;
    function warp(uint256) external;
    function addr(uint256) external returns (address);
    function sign(uint256, bytes32) external returns (uint8, bytes32, bytes32);
    function expectRevert(bytes calldata) external;
}

contract Rejecter { receive() external payable { revert("NO"); } }

contract ElyfTest {
    Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    ElyfIdentityRegistry idr;
    ElyfReputationRegistry rep;
    ElyfCredit credit;
    ElyfPayments payments;

    uint256 constant AGENT_PK = 0xA11CE;
    address owner; address agentW; address backer; address lender; address stranger; address payer;

    receive() external payable {}

    function eq(uint256 a, uint256 b, string memory m) internal pure { require(a == b, m); }
    function eqa(address a, address b, string memory m) internal pure { require(a == b, m); }

    function setUp() public {
        idr = new ElyfIdentityRegistry();
        rep = new ElyfReputationRegistry(address(idr));
        credit = new ElyfCredit(address(idr));
        payments = new ElyfPayments();
        owner = vm.addr(0x0E);
        agentW = vm.addr(AGENT_PK);
        backer = vm.addr(0xB0);
        lender = vm.addr(0x1E);
        stranger = vm.addr(0x57);
        payer = vm.addr(0x9A);
        vm.deal(owner, 100 ether); vm.deal(agentW, 100 ether); vm.deal(backer, 1000 ether);
        vm.deal(lender, 1000 ether); vm.deal(stranger, 100 ether); vm.deal(payer, 100 ether);
        vm.warp(1_800_000_000);
    }

    // ---------- helpers ----------
    function _register() internal returns (uint256 id) { vm.prank(owner); id = idr.register("https://elyf.example/r/a.json"); }
    function _sig(uint256 pk, uint256 id, address w, uint256 deadline) internal returns (bytes memory) {
        bytes32 h = idr.walletBindingHash(id, w, deadline);
        bytes32 digest = keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", h));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
        return abi.encodePacked(r, s, v);
    }
    function _bind(uint256 id) internal {
        uint256 dl = block.timestamp + 1 hours;
        bytes memory sig = _sig(AGENT_PK, id, agentW, dl);
        vm.prank(owner); idr.setAgentWallet(id, agentW, dl, sig);
    }
    function _agentWithLine(uint256 backing, uint256 pool) internal returns (uint256 id) {
        id = _register(); _bind(id);
        vm.prank(lender); credit.deposit{value: pool}();
        vm.prank(backer); credit.vouch{value: backing}(id);
    }

    // ---------- identity ----------
    function test_register() public {
        uint256 id = _register();
        eq(id, 1, "id"); eqa(idr.ownerOf(1), owner, "owner"); eq(idr.balanceOf(owner), 1, "balance");
        require(keccak256(bytes(idr.tokenURI(1))) == keccak256("https://elyf.example/r/a.json"), "uri");
        eq(idr.registeredAt(1), block.timestamp, "registeredAt"); eq(idr.ownerSince(1), block.timestamp, "ownerSince");
        require(idr.supportsInterface(0x80ac58cd), "erc721");
    }

    function test_bindWallet() public {
        uint256 id = _register(); _bind(id);
        eqa(idr.agentWallet(id), agentW, "wallet"); eq(idr.agentOfWallet(agentW), id, "reverse");
    }

    function test_bindWallet_rejectsWrongSigner() public {
        uint256 id = _register(); uint256 dl = block.timestamp + 1 hours;
        bytes memory sig = _sig(0xBAD, id, agentW, dl);
        vm.expectRevert(bytes("BAD_SIGNATURE")); vm.prank(owner); idr.setAgentWallet(id, agentW, dl, sig);
    }

    function test_bindWallet_rejectsExpiredAndNonOwner() public {
        uint256 id = _register(); uint256 dl = block.timestamp + 1 hours;
        bytes memory sig = _sig(AGENT_PK, id, agentW, dl);
        vm.expectRevert(bytes("NOT_AUTHORIZED")); vm.prank(stranger); idr.setAgentWallet(id, agentW, dl, sig);
        vm.warp(dl + 1);
        vm.expectRevert(bytes("EXPIRED")); vm.prank(owner); idr.setAgentWallet(id, agentW, dl, sig);
    }

    function test_walletCannotServeTwoAgents() public {
        uint256 a = _register(); _bind(a);
        uint256 b = _register(); uint256 dl = block.timestamp + 1 hours;
        bytes memory sig = _sig(AGENT_PK, b, agentW, dl);
        vm.expectRevert(bytes("WALLET_IN_USE")); vm.prank(owner); idr.setAgentWallet(b, agentW, dl, sig);
    }

    function test_transferClearsWalletAndRestartsClock() public {
        uint256 id = _register(); _bind(id);
        vm.warp(block.timestamp + 10 days);
        vm.prank(owner); idr.transferFrom(owner, stranger, id);
        eqa(idr.ownerOf(id), stranger, "new owner"); eqa(idr.agentWallet(id), address(0), "wallet cleared");
        eq(idr.agentOfWallet(agentW), 0, "reverse cleared"); eq(idr.ownerSince(id), block.timestamp, "clock restarted");
        vm.expectRevert(bytes("NOT_AUTHORIZED")); vm.prank(owner); idr.setAgentURI(id, "x");
    }

    function test_bindingSignatureIsTiedToOwner() public {
        uint256 id = _register(); uint256 dl = block.timestamp + 1 hours;
        bytes memory sig = _sig(AGENT_PK, id, agentW, dl); // signed while `owner` owns the agent
        vm.prank(owner); idr.transferFrom(owner, stranger, id);
        vm.expectRevert(bytes("BAD_SIGNATURE")); vm.prank(stranger); idr.setAgentWallet(id, agentW, dl, sig);
    }

    // ---------- reputation ----------
    function test_feedback() public {
        uint256 id = _register(); _bind(id);
        vm.prank(payer); rep.giveFeedback(id, 90, "speed", bytes32(0), "fast");
        eq(rep.feedbackCount(id), 1, "count");
        vm.expectRevert(bytes("SELF_FEEDBACK")); vm.prank(owner); rep.giveFeedback(id, 100, "", bytes32(0), "");
        vm.expectRevert(bytes("SELF_FEEDBACK")); vm.prank(agentW); rep.giveFeedback(id, 100, "", bytes32(0), "");
        vm.expectRevert(bytes("SCORE_RANGE")); vm.prank(payer); rep.giveFeedback(id, 101, "", bytes32(0), "");
        vm.expectRevert(bytes("NO_AGENT")); vm.prank(payer); rep.giveFeedback(99, 50, "", bytes32(0), "");
    }

    // ---------- payments ----------
    function test_payForwardsHype() public {
        uint256 before = agentW.balance;
        vm.prank(payer); payments.pay{value: 1.5 ether}(agentW, bytes32("inv-1"));
        eq(agentW.balance - before, 1.5 ether, "forwarded"); eq(address(payments).balance, 0, "holds nothing");
        vm.expectRevert(bytes("ZERO")); vm.prank(payer); payments.pay{value: 0}(agentW, bytes32(0));
        vm.expectRevert(bytes("BAD_RECIPIENT")); vm.prank(payer); payments.pay{value: 1}(payer, bytes32(0));
        Rejecter rj = new Rejecter();
        vm.expectRevert(bytes("TRANSFER_FAILED")); vm.prank(payer); payments.pay{value: 1}(address(rj), bytes32(0));
    }

    // ---------- credit ----------
    function test_poolDepositWithdraw() public {
        vm.prank(lender); credit.deposit{value: 100 ether}();
        eq(credit.cash(), 100 ether, "cash");
        uint256 s = credit.shares(lender);
        uint256 before = lender.balance;
        vm.prank(lender); credit.withdraw(s);
        require(lender.balance - before >= 100 ether - 1, "withdrawn");
        eq(credit.totalShares(), 0, "shares burned");
    }

    function test_borrowAndRepayOnTime_feeGoesToLenders() public {
        uint256 id = _agentWithLine(50 ether, 100 ether);
        eq(credit.creditLine(id), 50 ether, "line");
        uint256 fee = credit.feeFor(10 ether, 30 days);
        require(fee > 0, "fee");
        uint256 w0 = agentW.balance;
        vm.prank(agentW); credit.borrow(id, 10 ether, uint32(30 days));
        eq(agentW.balance - w0, 10 ether, "disbursed"); eq(credit.outstanding(), 10 ether, "outstanding");
        vm.warp(block.timestamp + 10 days);
        uint256 p0 = payer.balance;
        vm.prank(payer); credit.repay{value: 10 ether + fee + 1 ether}(id); // excess is refunded
        eq(p0 - payer.balance, 10 ether + fee, "refund of excess");
        eq(credit.outstanding(), 0, "cleared"); eq(credit.cash(), 100 ether + fee, "fee to pool");
        uint256 l0 = lender.balance; uint256 s = credit.shares(lender);
        vm.prank(lender); credit.withdraw(s);
        require(lender.balance - l0 > 100 ether, "lender earned the fee");
    }

    function test_borrowRules() public {
        uint256 id = _agentWithLine(5 ether, 100 ether);
        vm.expectRevert(bytes("NOT_AGENT_WALLET")); vm.prank(owner); credit.borrow(id, 1 ether, uint32(7 days));
        vm.expectRevert(bytes("OVER_LINE")); vm.prank(agentW); credit.borrow(id, 5 ether, uint32(7 days));
        vm.expectRevert(bytes("BAD_TERMS")); vm.prank(agentW); credit.borrow(id, 1 ether, uint32(31 days));
        vm.prank(agentW); credit.borrow(id, 1 ether, uint32(7 days));
        vm.expectRevert(bytes("OPEN_LOAN")); vm.prank(agentW); credit.borrow(id, 1 ether, uint32(7 days));
    }

    function test_backingLockedWhileLoanOpen() public {
        uint256 id = _agentWithLine(5 ether, 100 ether);
        vm.prank(agentW); credit.borrow(id, 4 ether, uint32(7 days));
        uint256 s = credit.stakeShares(id, backer);
        vm.expectRevert(bytes("BACKING_IN_USE")); vm.prank(backer); credit.unvouch(id, s);
        uint256 debt = 4 ether + credit.feeFor(4 ether, 7 days);
        vm.prank(agentW); credit.repay{value: debt}(id);
        uint256 b0 = backer.balance;
        vm.prank(backer); credit.unvouch(id, s);
        eq(backer.balance - b0, 5 ether, "backing returned");
    }

    function test_defaultUsesBackingFirst() public {
        uint256 id = _agentWithLine(5 ether, 100 ether);
        vm.prank(agentW); credit.borrow(id, 4 ether, uint32(7 days));
        uint256 debt = 4 ether + credit.feeFor(4 ether, 7 days);
        vm.expectRevert(bytes("NOT_OVERDUE")); credit.markDefault(id);
        vm.warp(block.timestamp + 7 days + 3 days + 1);
        vm.prank(stranger); credit.markDefault(id);
        require(credit.hasDefaulted(id), "defaulted"); eq(credit.creditLine(id), 0, "line closed");
        eq(credit.totalStake(id), 5 ether - debt, "stake reduced by debt");
        eq(credit.cash(), 100 ether - 4 ether + debt, "pool made whole"); eq(credit.outstanding(), 0, "outstanding");
        vm.expectRevert(bytes("AGENT_DEFAULTED")); vm.prank(backer); credit.vouch{value: 1 ether}(id);
        uint256 s = credit.stakeShares(id, backer); uint256 b0 = backer.balance;
        vm.prank(backer); credit.unvouch(id, s);
        eq(backer.balance - b0, 5 ether - debt, "remaining backing returned");
    }

    function test_paramsOnlyOwnerWithinLimits() public {
        vm.expectRevert(bytes("NOT_OWNER")); vm.prank(stranger); credit.setParams(1000, 30 days, 3 days, false);
        vm.expectRevert(bytes("LIMIT")); credit.setParams(6000, 30 days, 3 days, false);
        credit.setParams(1000, 60 days, 5 days, true);
        eq(credit.aprBps(), 1000, "apr"); require(credit.borrowingPaused(), "paused");
        uint256 id = _agentWithLine(5 ether, 10 ether);
        vm.expectRevert(bytes("PAUSED")); vm.prank(agentW); credit.borrow(id, 1 ether, uint32(7 days));
    }
}
