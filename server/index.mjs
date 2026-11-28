import { createMarket } from './market.mjs';
import { createServer } from 'node:http';
import { randomBytes, randomInt } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  Contract,
  JsonRpcProvider,
  Wallet,
  getAddress,
  verifyMessage,
} from 'ethers';
import {
  approvalTypes,
  craftItem,
  economyState,
  mineRock,
  recipes,
} from '../src/economy.mjs';

const chainId = 11155111;
const authorizationSeconds = 300;
const origin = new URL(process.env.EARTHFALL_ORIGIN ?? 'http://localhost:5173')
  .origin;
const db = new DatabaseSync(process.env.EARTHFALL_DB ?? 'earthfall.db');
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA busy_timeout = 5000;
  CREATE TABLE IF NOT EXISTS inventory (wallet TEXT PRIMARY KEY, state TEXT NOT NULL, last_click INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE IF NOT EXISTS challenge (wallet TEXT PRIMARY KEY, message TEXT NOT NULL, expires INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS session (token TEXT PRIMARY KEY, wallet TEXT NOT NULL, expires INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS reservation (
    id TEXT PRIMARY KEY, wallet TEXT NOT NULL, item INTEGER NOT NULL,
    contract TEXT NOT NULL, deadline INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS reservations_by_wallet ON reservation(wallet);
  CREATE TABLE IF NOT EXISTS action_receipt (
    wallet TEXT NOT NULL, action TEXT NOT NULL, id TEXT NOT NULL, reward TEXT,
    PRIMARY KEY(wallet, action, id)
  );
`);

const address = process.env.EARTHFALL_CONTRACT
  ? getAddress(process.env.EARTHFALL_CONTRACT)
  : '';
const key = process.env.EARTHFALL_SIGNER_KEY;
const rpc = process.env.SEPOLIA_RPC_URL;
const provider = rpc ? new JsonRpcProvider(rpc) : null;
const issuer = key ? new Wallet(key) : null;
const contract =
  provider && address
    ? new Contract(
        address,
        [
          'function launchSigner() view returns(address)',
          'function currentSeason() view returns(uint256)',
          'function usedApproval(bytes32) view returns(bool)',
        ],
        provider,
      )
    : null;

const now = () => Math.floor(Date.now() / 1000);
const load = (wallet) =>
  db.prepare('SELECT * FROM inventory WHERE wallet = ?').get(wallet);
const readState = (wallet) =>
  JSON.parse(load(wallet)?.state ?? JSON.stringify(economyState()));
const stateReply = (wallet) => ({
  state: readState(wallet),
  pending: db
    .prepare('SELECT count(*) AS count FROM reservation WHERE wallet = ?')
    .get(wallet).count,
});
const save = (wallet, state, lastClick = load(wallet)?.last_click ?? 0) =>
  db
    .prepare(
      'INSERT INTO inventory VALUES (?, ?, ?) ON CONFLICT(wallet) DO UPDATE SET state=excluded.state,last_click=excluded.last_click',
    )
    .run(wallet, JSON.stringify(state), lastClick);

function transaction(run) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = run();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function requireGame(condition, message, status = 400) {
  if (!condition) throw Object.assign(new Error(message), { status });
}

const market = createMarket({
  db,
  provider,
  issuer,
  readState,
  save,
  transaction,
  requireGame,
});

async function reconcile(wallet) {
  if (
    !contract ||
    !db.prepare('SELECT 1 FROM reservation WHERE wallet = ?').get(wallet)
  )
    return;
  const rows = db
    .prepare('SELECT * FROM reservation WHERE wallet = ? AND contract = ?')
    .all(wallet, address);
  if (!rows.length) return;
  // 만료 시각을 지난 확정 블록에서도 사용되지 않은 승인만 반환한다.
  const block = await provider.getBlock('finalized');
  if (!block) return;
  const settled = await Promise.all(
    rows.map(async (row) => ({
      ...row,
      used: await contract.usedApproval(row.id, { blockTag: block.number }),
    })),
  );
  transaction(() => {
    const state = readState(wallet);
    for (const row of settled) {
      if (!row.used && row.deadline >= block.timestamp) continue;
      if (
        db.prepare('DELETE FROM reservation WHERE id = ?').run(row.id)
          .changes &&
        !row.used
      )
        state.items[row.item]++;
    }
    save(wallet, state);
  });
}

async function bodyOf(req) {
  let data = '';
  for await (const chunk of req) {
    data += chunk;
    requireGame(data.length <= 8192, '요청이 너무 큽니다.', 413);
  }
  try {
    return JSON.parse(data || '{}');
  } catch {
    throw Object.assign(new Error('요청 형식이 올바르지 않습니다.'), {
      status: 400,
    });
  }
}

async function handle(req) {
  const route = req.url;
  const read = req.method === 'GET';
  requireGame(read || req.method === 'POST', '지원하지 않는 요청입니다.', 405);
  if (!read)
    requireGame(
      req.headers.origin === origin,
      '허용되지 않은 요청입니다.',
      403,
    );
  if (read && route === '/api/economy/config')
    return { address, signer: issuer?.address ?? '' };

  if (read && route === '/api/economy/market') return market.board();

  const body = read ? {} : await bodyOf(req);
  requireGame(
    body && typeof body === 'object' && !Array.isArray(body),
    '요청 형식이 올바르지 않습니다.',
  );
  if (
    !read &&
    (route === '/api/economy/challenge' || route === '/api/economy/login')
  ) {
    requireGame(
      /^0x[a-f0-9]{40}$/i.test(body.wallet ?? ''),
      '지갑 주소를 확인해주세요.',
    );
    const wallet = getAddress(body.wallet.toLowerCase());
    if (route.endsWith('/challenge')) {
      const expires = now() + 300;
      const message = `EARTHFALL 인벤토리 로그인\n${origin}\nWallet: ${wallet}\nNonce: ${randomBytes(24).toString('hex')}\nExpires: ${expires}`;
      db.prepare('DELETE FROM challenge WHERE expires <= ?').run(now());
      db.prepare('INSERT OR REPLACE INTO challenge VALUES (?, ?, ?)').run(
        wallet,
        message,
        expires,
      );
      return { message };
    }
    const challenge = db
      .prepare('SELECT * FROM challenge WHERE wallet = ?')
      .get(wallet);
    requireGame(
      challenge && challenge.expires > now(),
      '로그인 요청이 만료되었습니다.',
      401,
    );
    let recovered;
    try {
      recovered = verifyMessage(challenge.message, body.signature);
    } catch {}
    requireGame(recovered === wallet, '지갑 서명을 확인할 수 없습니다.', 401);
    const token = randomBytes(32).toString('hex');
    transaction(() => {
      const consumed = db
        .prepare(
          'DELETE FROM challenge WHERE wallet = ? AND message = ? AND expires > ?',
        )
        .run(wallet, challenge.message, now());
      requireGame(
        consumed.changes === 1,
        '로그인 요청을 다시 시작해주세요.',
        401,
      );
      db.prepare('DELETE FROM session WHERE expires <= ?').run(now());
      db.prepare('INSERT INTO session VALUES (?, ?, ?)').run(
        token,
        wallet,
        now() + 86400,
      );
    });
    return { token };
  }
  const token = req.headers.authorization?.match(
    /^Bearer ([a-f0-9]{64})$/,
  )?.[1];
  const session =
    token &&
    db
      .prepare('SELECT * FROM session WHERE token = ? AND expires > ?')
      .get(token, now());
  requireGame(session, '인벤토리 지갑 인증이 필요합니다.', 401);
  const { wallet } = session;

  if (!read && route === '/api/economy/market/list')
    return market.list(wallet, body);

  if (read && route === '/api/economy/state') {
    // RPC 장애가 발생해도 재고 조회와 채굴은 유지한다. 예약은 확정 상태를 읽을 때 정산한다.
    await reconcile(wallet).catch((error) =>
      console.error('Reservation reconciliation:', error.code ?? error.name),
    );
    return stateReply(wallet);
  }

  if (
    !read &&
    (route === '/api/economy/mine' || route === '/api/economy/craft')
  ) {
    requireGame(
      typeof body.id === 'string' && /^[a-f0-9-]{36}$/i.test(body.id),
      '요청 식별자를 확인해주세요.',
    );
    return transaction(() => {
      const previous = db
        .prepare(
          'SELECT reward FROM action_receipt WHERE wallet=? AND action=? AND id=?',
        )
        .get(wallet, route, body.id);
      if (previous) return { ...stateReply(wallet), reward: previous.reward };
      const state = readState(wallet);
      const row = load(wallet);
      let reward = null;
      let lastClick = row?.last_click ?? 0;
      if (route.endsWith('/mine')) {
        const time = Date.now();
        requireGame(time - lastClick >= 100, '잠시 후 다시 채굴해주세요.', 429);
        lastClick = time;
        reward = mineRock(state, body.mine, body.rock, randomInt(100));
      } else craftItem(state, body.item);
      save(wallet, state, lastClick);
      db.prepare('INSERT INTO action_receipt VALUES (?, ?, ?, ?)').run(
        wallet,
        route,
        body.id,
        reward,
      );
      return { ...stateReply(wallet), reward };
    });
  }

  if (!read && route === '/api/economy/approval') {
    requireGame(
      contract &&
        issuer &&
        typeof body.contract === 'string' &&
        address.toLowerCase() === body.contract.toLowerCase(),
      '서버에 연결된 V3 컨트랙트를 사용해주세요.',
      503,
    );
    const { item, latitude, longitude, season } = body;
    requireGame(
      recipes.some((recipe) => recipe.id === item),
      '제작 가능한 미사일을 선택해주세요.',
    );
    requireGame(
      Number.isInteger(latitude) &&
        Math.abs(latitude) <= 900000 &&
        Number.isInteger(longitude) &&
        Math.abs(longitude) <= 1800000,
      '좌표를 확인해주세요.',
    );
    requireGame(
      Number.isSafeInteger(season) && season > 0,
      '시즌을 확인해주세요.',
    );
    const [network, signer, current, block] = await Promise.all([
      provider.getNetwork(),
      contract.launchSigner(),
      contract.currentSeason(),
      provider.getBlock('latest'),
    ]);
    requireGame(
      network.chainId === BigInt(chainId) && signer === issuer.address && block,
      '발사 서버 설정을 확인해주세요.',
      503,
    );
    requireGame(
      current === BigInt(season),
      '시즌이 변경되었습니다. 다시 확인해주세요.',
      409,
    );
    requireGame(
      readState(wallet).items[item] > 0,
      '발사할 미사일이 부족합니다.',
      409,
    );
    const approval = {
      player: wallet,
      item,
      latitude,
      longitude,
      season,
      deadline: block.timestamp + authorizationSeconds,
      id: '0x' + randomBytes(32).toString('hex'),
    };
    const signature = await issuer.signTypedData(
      {
        name: 'EARTHFALL',
        version: '3',
        chainId,
        verifyingContract: address,
      },
      approvalTypes,
      approval,
    );
    return transaction(() => {
      const state = readState(wallet);
      requireGame(state.items[item] > 0, '발사할 미사일이 부족합니다.', 409);
      state.items[item]--;
      save(wallet, state);
      db.prepare('INSERT INTO reservation VALUES (?, ?, ?, ?, ?)').run(
        approval.id,
        wallet,
        item,
        address,
        approval.deadline,
      );
      return { ...stateReply(wallet), approval, signature };
    });
  }
  throw Object.assign(new Error('요청 경로를 찾을 수 없습니다.'), {
    status: 404,
  });
}

createServer(async (req, res) => {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  try {
    res.end(JSON.stringify(await handle(req)));
  } catch (error) {
    res.statusCode = error.status ?? 500;
    if (!error.status) console.error(error.code ?? error.name);
    res.end(
      JSON.stringify({
        error: error.status ? error.message : '요청을 완료하지 못했습니다.',
      }),
    );
  }
}).listen(Number(process.env.EARTHFALL_API_PORT ?? 8787), '127.0.0.1', () => {
  console.log('EARTHFALL inventory API ready');
});
