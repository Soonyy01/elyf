// One-off keeper run (for cron), using the server's database:  npm run keeper
import { runKeeperOnce } from '../lib/keeper.js';
import { cfg } from '../lib/config.js';
if (!cfg.keeperKey) { console.error('Set KEEPER_PRIVATE_KEY in .env (a dedicated wallet with a little HYPE for gas).'); process.exit(1); }
const marked = await runKeeperOnce();
console.log(marked.length ? `Marked defaulted: ${marked.map((x) => '#' + x).join(', ')}` : 'No overdue loans.');
