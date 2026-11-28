// Mainnet preflight: checks the live Elysium chain, the deployed Elyf contracts and server settings.
// Run after filling .env:  npm run check
import { cfg } from '../lib/config.js';
import { rpc, calldata } from '../lib/chain.js';

let fails = 0, warns = 0;
const pass = (m) => console.log('  PASS ', m);
const fail = (m) => { fails++; console.log('  FAIL ', m); };
const warn = (m) => { warns++; console.log('  WARN ', m); };
const isAddr = (a) => /^0x[0-9a-fA-F]{40}$/.test(a || '');
const eq = (a, b) => a && b && a.toLowerCase() === b.toLowerCase();
const callRaw = (to, sig, types = [], vals = []) => rpc('eth_call', [{ to, data: calldata(sig, types, vals) }, 'latest']);
const callAddr = async (to, sig) => '0x' + (await callRaw(to, sig)).slice(-40);
const callUint = async (...a) => BigInt(await callRaw(...a));
const hasCode = async (a) => (await rpc('eth_getCode', [a, 'latest'])).length > 2;

console.log('\nServer settings');
cfg.publicUrl.startsWith('https://') ? pass(`PUBLIC_URL ${cfg.publicUrl}`) : warn(`PUBLIC_URL is ${cfg.publicUrl}. Use https:// in production, because registration file URLs are built from it`);

console.log('\nElysium network');
try {
  const id = Number(BigInt(await rpc('eth_chainId')));
  id === 99901 && cfg.chainId === 99901 ? pass(`chain ID ${id} (Elysium mainnet) via ${cfg.rpcUrl}`) : fail(`RPC chain ID is ${id} and CHAIN_ID is ${cfg.chainId}; both must be 99901`);
  pass(`latest block ${Number(BigInt(await rpc('eth_blockNumber')))}`);
} catch (e) { fail(`cannot reach RPC ${cfg.rpcUrl}: ${e.message}`); }

console.log('\nContracts');
async function contract(name, a, checks) {
  if (!isAddr(a)) return fail(`${name}: address not set in .env`);
  try {
    if (!(await hasCode(a))) return fail(`${name}: no contract code at ${a}`);
    pass(`${name} at ${a}`);
    for (const [label, fn] of checks) { try { const [ok, d] = await fn(); ok ? pass(`${name}: ${label}`) : fail(`${name}: ${label} (${d})`); } catch (e) { fail(`${name}: ${label} (${e.message})`); } }
  } catch (e) { fail(`${name}: ${e.message}`); }
}
await contract('ElyfIdentityRegistry', cfg.identity, [
  ['supports ERC-721', async () => [(await callUint(cfg.identity, 'supportsInterface(bytes4)', ['bytes4'], ['0x80ac58cd'])) === 1n, 'no']],
  ['responds to totalAgents()', async () => { const n = await callUint(cfg.identity, 'totalAgents()'); return [n >= 0n, 'missing']; }],
]);
await contract('ElyfReputationRegistry', cfg.reputation, [
  ['points to the identity registry', async () => { const a = await callAddr(cfg.reputation, 'identity()'); return [eq(a, cfg.identity), a]; }],
]);
await contract('ElyfCredit', cfg.credit, [
  ['points to the identity registry', async () => { const a = await callAddr(cfg.credit, 'identity()'); return [eq(a, cfg.identity), a]; }],
  ['borrowing is open', async () => [(await callUint(cfg.credit, 'borrowingPaused()')) === 0n, 'paused by owner']],
]);
await contract('ElyfPayments', cfg.payments, []);
cfg.startBlock > 0 ? pass(`START_BLOCK ${cfg.startBlock}`) : warn('START_BLOCK is 0. Set it to the block where ElyfIdentityRegistry was deployed so the indexer starts there');

console.log('\nx402 reports');
cfg.reportPayTo ? (isAddr(cfg.reportPayTo) ? pass(`paid reports go to ${cfg.reportPayTo} at ${cfg.reportPriceHype} HYPE`) : fail('REPORT_PAY_TO is not a valid address')) : warn('REPORT_PAY_TO is empty, so full reports are free');

console.log(`\n${fails ? `${fails} check(s) FAILED` : 'All required checks passed'}${warns ? `, ${warns} warning(s)` : ''}.\n`);
process.exitCode = fails ? 1 : 0;
