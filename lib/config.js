// Configuration from .env (Node >= 22 built-in loader). Settlement is in native HYPE on Elysium.
try { process.loadEnvFile(process.env.ENV_FILE || '.env'); } catch {}
const e = process.env;
const num = (v, d) => (v === undefined || v === '' ? d : Number(v));

export const cfg = {
  port: num(e.PORT, 8787),
  publicUrl: (e.PUBLIC_URL || 'http://localhost:8787').replace(/\/$/, ''),
  dbPath: e.DB_PATH || './data/elyf.db',

  // Elysium mainnet by Kinetiq
  chainId: num(e.CHAIN_ID, 99901),
  rpcUrl: e.RPC_URL || 'https://rpc.elysium.kinetiq.xyz',
  explorer: (e.EXPLORER_URL || 'https://elysium.kinetiq.xyz').replace(/\/$/, ''),
  identity: e.IDENTITY_ADDRESS || '',
  reputation: e.REPUTATION_ADDRESS || '',
  credit: e.CREDIT_ADDRESS || '',
  payments: e.PAYMENTS_ADDRESS || '',
  startBlock: num(e.START_BLOCK, 0),
  confirmations: num(e.CONFIRMATIONS, 20),
  logChunk: num(e.LOG_CHUNK, 1500),
  pollMs: num(e.POLL_MS, 5000),
  indexerEnabled: e.INDEXER_ENABLED !== 'false',

  // Homepage design: 'manga' (default) or 'noir'. Both stay reachable at /noir and /manga.
  homeDesign: (e.HOME_DESIGN || 'manga').toLowerCase(),

  // Public social links shown in the footer (leave empty to hide)
  social: { x: e.SOCIAL_X || 'https://x.com/elyftech', telegram: e.SOCIAL_TELEGRAM || '', discord: e.SOCIAL_DISCORD || '', github: e.SOCIAL_GITHUB || '' },

  // Operator details shown on the Terms and Privacy pages
  operatorName: e.OPERATOR_NAME || '',
  operatorContact: e.OPERATOR_CONTACT || '',
  termsUpdated: e.TERMS_UPDATED || '',

  // Optional keeper that marks overdue loans as defaulted (pays gas only)
  keeperKey: e.KEEPER_PRIVATE_KEY || '',
  keeperIntervalMin: num(e.KEEPER_INTERVAL_MIN, 10),

  // x402: paid credit reports, settled in HYPE on Elysium
  reportPayTo: e.REPORT_PAY_TO || '',
  reportPriceHype: e.REPORT_PRICE_HYPE || '0.001',

  // Trust Score scales (amount of HYPE that earns full marks)
  backingFullHype: num(e.SCORE_BACKING_FULL_HYPE, 500),
  incomeFullHype: num(e.SCORE_INCOME_FULL_HYPE, 500),
  coveredFullHype: num(e.SCORE_COVERED_FULL_HYPE, 50),
  paymentMaxAgeSec: num(e.PAYMENT_MAX_AGE_SEC, 3600),
};
