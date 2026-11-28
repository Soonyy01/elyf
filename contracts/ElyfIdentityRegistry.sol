// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title Elyf Identity Registry — agent identities on Elysium, modeled on the ERC-8004 Identity Registry.
/// @notice Each agent is an ERC-721 token. The holder is the agent's owner. The token records the URI of the
///         agent's registration file and the wallet where the agent transacts and gets paid. Binding a wallet
///         requires a signature from that wallet, so ownership of the payment address is proven on-chain.
///         Transferring the agent clears its wallet and restarts its ownership clock.
contract ElyfIdentityRegistry {
    string public constant name = "Elyf Agent";
    string public constant symbol = "ELYF-AGENT";
    bytes32 public constant WALLET_TYPEHASH = keccak256("ELYF_AGENT_WALLET");

    uint256 public totalAgents;
    mapping(uint256 => address) private _owners;
    mapping(address => uint256) private _balances;
    mapping(uint256 => address) public getApproved;
    mapping(address => mapping(address => bool)) public isApprovedForAll;
    mapping(uint256 => string) private _uris;
    mapping(uint256 => address) public agentWallet;     // agentId => wallet
    mapping(address => uint256) public agentOfWallet;   // wallet => agentId (0 = none)
    mapping(uint256 => uint64) public registeredAt;
    mapping(uint256 => uint64) public ownerSince;

    event Transfer(address indexed from, address indexed to, uint256 indexed tokenId);
    event Approval(address indexed owner, address indexed approved, uint256 indexed tokenId);
    event ApprovalForAll(address indexed owner, address indexed operator, bool approved);
    event Registered(uint256 indexed agentId, string agentURI, address indexed owner);
    event URIUpdated(uint256 indexed agentId, string agentURI);
    event AgentWalletSet(uint256 indexed agentId, address indexed wallet);

    function register(string calldata agentURI) external returns (uint256 agentId) {
        agentId = ++totalAgents;
        _owners[agentId] = msg.sender;
        _balances[msg.sender] += 1;
        _uris[agentId] = agentURI;
        registeredAt[agentId] = uint64(block.timestamp);
        ownerSince[agentId] = uint64(block.timestamp);
        emit Transfer(address(0), msg.sender, agentId);
        emit Registered(agentId, agentURI, msg.sender);
    }

    function setAgentURI(uint256 id, string calldata uri) external {
        require(_isAuthorized(msg.sender, id), "NOT_AUTHORIZED");
        _uris[id] = uri;
        emit URIUpdated(id, uri);
    }

    /// @notice Bind `wallet` to agent `id`. `signature` must be the wallet's personal_sign over walletBindingHash().
    function setAgentWallet(uint256 id, address wallet, uint256 deadline, bytes calldata signature) external {
        require(_isAuthorized(msg.sender, id), "NOT_AUTHORIZED");
        require(block.timestamp <= deadline, "EXPIRED");
        require(wallet != address(0), "ZERO_WALLET");
        require(agentOfWallet[wallet] == 0 || agentOfWallet[wallet] == id, "WALLET_IN_USE");
        bytes32 digest = keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", walletBindingHash(id, wallet, deadline)));
        require(_recover(digest, signature) == wallet, "BAD_SIGNATURE");
        _clearWallet(id);
        agentWallet[id] = wallet;
        agentOfWallet[wallet] = id;
        emit AgentWalletSet(id, wallet);
    }

    function clearAgentWallet(uint256 id) external {
        require(_isAuthorized(msg.sender, id), "NOT_AUTHORIZED");
        _clearWallet(id);
        emit AgentWalletSet(id, address(0));
    }

    function walletBindingHash(uint256 id, address wallet, uint256 deadline) public view returns (bytes32) {
        return keccak256(abi.encode(WALLET_TYPEHASH, block.chainid, address(this), id, wallet, ownerOf(id), deadline));
    }

    function _clearWallet(uint256 id) internal {
        address w = agentWallet[id];
        if (w != address(0)) { delete agentOfWallet[w]; delete agentWallet[id]; }
    }

    function _recover(bytes32 digest, bytes calldata sig) internal pure returns (address) {
        require(sig.length == 65, "SIG_LENGTH");
        bytes32 r; bytes32 s; uint8 v;
        assembly { r := calldataload(sig.offset) s := calldataload(add(sig.offset, 32)) v := byte(0, calldataload(add(sig.offset, 64))) }
        if (v < 27) v += 27;
        require(v == 27 || v == 28, "SIG_V");
        require(uint256(s) <= 0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0, "SIG_S");
        address a = ecrecover(digest, v, r, s);
        require(a != address(0), "SIG_INVALID");
        return a;
    }

    function tokenURI(uint256 id) external view returns (string memory) { ownerOf(id); return _uris[id]; }

    // --- ERC-721 ---
    function ownerOf(uint256 id) public view returns (address o) { o = _owners[id]; require(o != address(0), "NO_AGENT"); }
    function balanceOf(address a) external view returns (uint256) { require(a != address(0), "ZERO"); return _balances[a]; }
    function approve(address to, uint256 id) external {
        address o = ownerOf(id);
        require(msg.sender == o || isApprovedForAll[o][msg.sender], "NOT_AUTHORIZED");
        getApproved[id] = to; emit Approval(o, to, id);
    }
    function setApprovalForAll(address op, bool ok) external { isApprovedForAll[msg.sender][op] = ok; emit ApprovalForAll(msg.sender, op, ok); }
    function transferFrom(address from, address to, uint256 id) public {
        require(ownerOf(id) == from, "WRONG_FROM");
        require(to != address(0), "ZERO_TO");
        require(_isAuthorized(msg.sender, id), "NOT_AUTHORIZED");
        delete getApproved[id];
        _balances[from] -= 1; _balances[to] += 1; _owners[id] = to;
        ownerSince[id] = uint64(block.timestamp);
        if (agentWallet[id] != address(0)) { _clearWallet(id); emit AgentWalletSet(id, address(0)); }
        emit Transfer(from, to, id);
    }
    function safeTransferFrom(address from, address to, uint256 id) external { transferFrom(from, to, id); }
    function safeTransferFrom(address from, address to, uint256 id, bytes calldata) external { transferFrom(from, to, id); }
    function _isAuthorized(address s, uint256 id) internal view returns (bool) {
        address o = ownerOf(id); return s == o || getApproved[id] == s || isApprovedForAll[o][s];
    }
    function supportsInterface(bytes4 i) external pure returns (bool) { return i == 0x01ffc9a7 || i == 0x80ac58cd || i == 0x5b5e139f; }
}
