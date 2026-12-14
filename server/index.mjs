import { createMarket } from './market.mjs';
import { createKeeper } from './keeper.mjs';
import { createRounds } from './rounds.mjs';
import { createLimiter } from './limits.mjs';
import { createServer } from 'node:http';
import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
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
  maxLaunchQuantity,
  mineRock,
  recipes,
} from '../src/economy.mjs';

const chainId = 11155111;
const authorizationSeconds = 300;
// 발사 횟수는 제한하지 않는다. 대신 지갑마다 동시에 처리 중인 승인 수와 승인 요청 간격을 제한해
// 스크립트 사용자가 화면 사용자보다 한 블록에 훨씬 많이 쏘거나 RPC 사용량을 소진하지 않게 한다.
const pendingLimit = 2;
const approvalIntervalMs = 1000;
const origin = new URL(process.env.EARTHFALL_ORIGIN ?? 'http://localhost:5174')
  .origin;
const db = new DatabaseSync(process.env.EARTHFALL_DB ?? 'earthfall-sepolia.db');
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA busy_timeout = 5000;
  CREATE TABLE IF NOT EXISTS inventory (wallet TEXT PRIMARY KEY, state TEXT NOT NULL, last_click INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE IF NOT EXISTS used_challenge (nonce TEXT PRIMARY KEY, expires INTEGER NOT NULL);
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
// 최신 블록에서 사용이 확인된 승인을 표시한다. 대기 승인 상한 계산에만 쓰고 재고 복구는 확정 블록 기준으로 한다.
if (!db.prepare('PRAGMA table_info(reservation)').all().some((column) => column.name === 'seen_used'))
  db.exec('ALTER TABLE reservation ADD COLUMN seen_used INTEGER NOT NULL DEFAULT 0');
// 지난 라운드의 예약은 사용되지 않았어도 재고로 돌려주지 않는다.
if (!db.prepare('PRAGMA table_info(reservation)').all().some((column) => column.name === 'round'))
  db.exec('ALTER TABLE reservation ADD COLUMN round TEXT');
if (!db.prepare('PRAGMA table_info(reservation)').all().some((column) => column.name === 'quantity'))
  db.exec('ALTER TABLE reservation ADD COLUMN quantity INTEGER NOT NULL DEFAULT 1');

// 채굴·제작 기록은 같은 요청이 두 번 처리되는 것만 막으므로 하루 뒤 지운다.
// 파편 수령 기록은 중복 수령을 막아야 하므로 지우지 않는다.
if (!db.prepare('PRAGMA table_info(action_receipt)').all().some((column) => column.name === 'created')) {
  db.exec('ALTER TABLE action_receipt ADD COLUMN created INTEGER NOT NULL DEFAULT 0');
  db.prepare('UPDATE action_receipt SET created = ?').run(Math.floor(Date.now() / 1000));
}
db.exec('CREATE INDEX IF NOT EXISTS receipts_by_time ON action_receipt(created)');
const insertReceipt = db.prepare(
  'INSERT OR IGNORE INTO action_receipt (wallet, action, id, reward, created) VALUES (?, ?, ?, ?, ?)',
);
const pruneReceipts = () =>
  db
    .prepare(
      "DELETE FROM action_receipt WHERE created < ? AND action IN ('/api/economy/mine', '/api/economy/craft')",
    )
    .run(now() - 86400);

const address = process.env.EARTHFALL_CONTRACT
  ? getAddress(process.env.EARTHFALL_CONTRACT)
  : '';
// 이 지갑을 연결한 브라우저에만 설정 화면을 보여준다. 공개 주소이며, 비어 있으면 아무에게도 보이지 않는다.
const admin = process.env.EARTHFALL_ADMIN_ADDRESS
  ? getAddress(process.env.EARTHFALL_ADMIN_ADDRESS)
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
          'function version() view returns(uint256)',
          'function maxQuantity() view returns(uint8)',
          'function seasonDuration() view returns(uint256)',
          'function seasons(uint256) view returns(uint64 startedAt,uint64 endedAt,uint64 startBlock,uint32 damage,uint32 drops,uint8 reason)',
          'function contests(uint256) view returns(uint8 phase,uint64 recruitmentEnds,uint256 entrants,uint256 fees,uint256 carriedPrize)',
          'function advance(uint256 round)',
          'function recruitmentDuration() view returns(uint256)',
          'function joined(uint256,address) view returns(bool)',
          'function scores(uint256,address) view returns(uint32)',
        ],
        provider,
      )
    : null;

const rounds = createRounds({ contract, address, db });

if (contract && provider && process.env.EARTHFALL_ROUND_KEEPER_KEY) {
  const advanceRound = createKeeper({
    contract,
    wallet: new Wallet(process.env.EARTHFALL_ROUND_KEEPER_KEY, provider),
    provider,
    chainId,
  });
  void advanceRound();
  setInterval(advanceRound, 15000).unref();
}

// 네트워크, 발사 서명자, 버전과 방어 시간은 배포 후 바뀌지 않으므로 처음 한 번만 읽는다.
// 조회가 실패하면 캐시를 비워 다음 요청에서 다시 읽는다.
let staticInfo;
const contractInfo = () =>
  (staticInfo ??= Promise.all([
    provider.getNetwork(),
    contract.launchSigner(),
    contract.version(),
    contract.seasonDuration(),
    // 수량 발사를 지원하기 전에 배포한 컨트랙트에는 이 값이 없다.
    contract.maxQuantity().catch((error) => {
      if (error.code === 'CALL_EXCEPTION' || error.code === 'BAD_DATA') return 0n;
      throw error;
    }),
  ])
    .then(([network, signer, version, duration, maxQuantity]) => ({
      chainId: network.chainId,
      signer,
      version,
      duration,
      maxQuantity,
    }))
    .catch((error) => {
      staticInfo = undefined;
      throw error;
    }));
const allowApproval = createLimiter(1, 1000 / approvalIntervalMs);
// 여러 지갑을 만들어 RPC 사용량을 소진하지 못하게 지갑별 제한과 서버 전체 제한을 함께 둔다.
const allowWalletRpc = createLimiter(10, 1);
const allowServerRpc = createLimiter(60, 5);
const allowReconcile = createLimiter(1, 1 / 5);
const allowLogin = createLimiter(5, 1 / 10);
function limitRpc(wallet) {
  requireGame(
    allowWalletRpc(wallet) && allowServerRpc(),
    '요청이 많습니다. 잠시 후 다시 시도해주세요.',
    429,
  );
}

// 로그인 문구는 저장하지 않고 서버 비밀값으로 확인한다. 다른 사람이 같은 주소로 요청해도 서로 영향을 주지 않는다.
const loginSecret = randomBytes(32);
const challengeSeal = (wallet, nonce, expires) =>
  createHmac('sha256', loginSecret)
    .update([wallet, nonce, expires].join('|'))
    .digest('hex');
const challengeMessage = (wallet, nonce, expires) =>
  `EARTHFALL 인벤토리 로그인\n${origin}\nWallet: ${wallet}\nNonce: ${nonce}-${challengeSeal(wallet, nonce, expires)}\nExpires: ${expires}`;

const now = () => Math.floor(Date.now() / 1000);
pruneReceipts();
setInterval(pruneReceipts, 3600_000).unref();
const load = (wallet) =>
  db.prepare('SELECT * FROM inventory WHERE wallet = ?').get(wallet);
// 미사일, 광물과 바위 진행도는 라운드마다 새로 시작한다. 다른 라운드에서 저장한 재고는 빈 재고로 읽는다.
const readState = (wallet) => {
  const row = load(wallet);
  if (!row) return economyState();
  const state = JSON.parse(row.state);
  return rounds.tag() && state.round !== rounds.tag() ? economyState() : state;
};
const stateReply = (wallet) => ({
  state: readState(wallet),
  pending: db
    .prepare('SELECT coalesce(sum(quantity), 0) AS count FROM reservation WHERE wallet = ? AND round = ?')
    .get(wallet, rounds.tag()).count,
});
const save = (wallet, state, lastClick = load(wallet)?.last_click ?? 0) =>
  db
    .prepare(
      'INSERT INTO inventory VALUES (?, ?, ?) ON CONFLICT(wallet) DO UPDATE SET state=excluded.state,last_click=excluded.last_click',
    )
    .run(wallet, JSON.stringify({ ...state, round: rounds.tag() ?? state.round }), lastClick);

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

// 재료 부족처럼 게임 규칙이 막은 요청은 이유를 그대로 알려준다.
function rule(run) {
  try {
    return run();
  } catch (error) {
    throw Object.assign(error, { status: 400 });
  }
}

// 라운드가 끝나면 미사일이 사라지므로, 산 미사일이 확정되어 쓸 시간이 남도록 종료 20분 전에 판매를 마감한다.
const saleCutoff = 1200;
async function saleDeadline(head) {
  const opts = { blockTag: head.number };
  const [{ duration }, contest, season] = await Promise.all([
    contractInfo(),
    contract.contests(rounds.number(), opts),
    contract.seasons(rounds.number(), opts),
  ]);
  const ends = Number(contest.recruitmentEnds);
  const start = contest.phase === 1n ? Number(season.startedAt) : Math.max(ends, head.timestamp);
  const deadline = start + Number(duration) - saleCutoff;
  requireGame(
    contest.phase <= 1n && deadline > head.timestamp,
    '라운드 종료 20분 전부터는 판매 등록을 할 수 없습니다.',
    409,
  );
  return deadline;
}

const market = createMarket({
  db,
  rounds,
  saleDeadline,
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
    .prepare('SELECT * FROM reservation WHERE wallet = ?')
    .all(wallet);
  if (!rows.length) return;
  // 만료 시각을 지난 확정 블록에서도 사용되지 않은 승인만 반환한다.
  const block = await provider.getBlock('finalized');
  if (!block) return;
  const settled = await Promise.all(
    rows.map(async (row) => ({
      ...row,
      used: await (row.contract === address ? contract : contract.attach(row.contract))
        .usedApproval(row.id, { blockTag: block.number }),
    })),
  );
  transaction(() => {
    const state = readState(wallet);
    for (const row of settled) {
      if (!row.used && row.deadline >= block.timestamp) continue;
      if (
        // 조회하는 동안 다시 발사해 기한이 늘어난 예약은 건드리지 않는다.
        db
          .prepare('DELETE FROM reservation WHERE id = ? AND deadline = ?')
          .run(row.id, row.deadline).changes &&
        !row.used &&
        row.round === rounds.tag()
      )
        state.items[row.item] += row.quantity;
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
    return { address, signer: issuer?.address ?? '', admin };

  if (read && route === '/api/economy/market') {
    await rounds.refresh().catch(() => {});
    return market.board();
  }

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
      const message = challengeMessage(
        wallet,
        randomBytes(24).toString('hex'),
        expires,
      );
      return { message };
    }
    const [, nonce, seal, expiry] =
      String(body.message).match(/\nNonce: ([a-f0-9]{48})-([a-f0-9]{64})\nExpires: (\d{1,12})$/) ?? [];
    const expires = Number(expiry);
    requireGame(
      nonce &&
        expires > now() &&
        timingSafeEqual(
          Buffer.from(seal),
          Buffer.from(challengeSeal(wallet, nonce, expires)),
        ),
      '로그인 요청이 만료되었습니다.',
      401,
    );
    let recovered;
    try {
      // 클라이언트가 보낸 문구 대신 서버가 다시 만든 문구로 서명을 확인한다.
      recovered = verifyMessage(
        challengeMessage(wallet, nonce, expires),
        body.signature,
      );
    } catch {}
    requireGame(recovered === wallet, '지갑 서명을 확인할 수 없습니다.', 401);
    // 서명을 확인한 뒤에 세므로 다른 사람이 이 지갑의 로그인 횟수를 소진할 수 없다.
    requireGame(
      allowLogin(wallet),
      '로그인 요청이 많습니다. 잠시 후 다시 시도해주세요.',
      429,
    );
    const token = randomBytes(32).toString('hex');
    transaction(() => {
      db.prepare('DELETE FROM used_challenge WHERE expires <= ?').run(now());
      const consumed = db
        .prepare('INSERT OR IGNORE INTO used_challenge VALUES (?, ?)')
        .run(nonce, expires);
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
  // 라운드가 바뀌면 재고가 초기화되므로 재고를 읽거나 바꾸기 전에 현재 라운드를 확인한다.
  await rounds.refresh().catch(() => {
    requireGame(read, '현재 라운드를 확인할 수 없습니다. 잠시 후 다시 시도해주세요.', 503);
  });

  if (!read && route === '/api/economy/market/list')
    return market.list(wallet, body, () => limitRpc(wallet));

  if (!read && route === '/api/economy/defense-fragment') {
    const { round } = body;
    requireGame(contract && address.toLowerCase() === String(body.contract).toLowerCase(), '서버에 연결된 방어 컨트랙트를 사용해주세요.');
    requireGame(Number.isSafeInteger(round) && round > 0, '라운드 번호를 확인해주세요.');
    const id = address.toLowerCase() + ':' + round;
    if (db.prepare('SELECT 1 FROM action_receipt WHERE wallet=? AND action=? AND id=?').get(wallet, route, id))
      return { ...stateReply(wallet), reward: null };
    limitRpc(wallet);
    const [info, block] = await Promise.all([
      contractInfo(),
      provider.getBlock('finalized'),
    ]);
    requireGame(info.chainId === BigInt(chainId) && block, 'Sepolia 확정 블록을 확인할 수 없습니다.', 503);
    const opts = { blockTag: block.number };
    const [contest, score] = await Promise.all([
      contract.contests(round, opts),
      contract.scores(round, wallet, opts),
    ]);
    requireGame(contest.phase === 4n && score > 0n, '요격 성공이 확정되고 피해를 준 라운드에서 수령할 수 있습니다.');
    return transaction(() => {
      const receipt = insertReceipt.run(wallet, route, id, 'hematite', now());
      if (receipt.changes) {
        const state = readState(wallet);
        state.minerals.hematite++;
        save(wallet, state);
      }
      return { ...stateReply(wallet), reward: receipt.changes ? 'hematite' : null };
    });
  }

  if (read && route === '/api/economy/state') {
    // RPC 장애가 발생해도 재고 조회는 유지한다. 예약은 확정 상태를 읽을 때 정산한다.
    // 화면은 5초마다 재고를 읽으므로 정산은 그보다 자주 하지 않는다.
    if (allowReconcile(wallet))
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
    if (route.endsWith('/mine')) {
      const entered = await rounds.hasEntered(wallet, () => limitRpc(wallet)).catch((error) => {
        if (error.status) throw error;
        throw Object.assign(new Error('라운드 참가 여부를 확인할 수 없습니다. 잠시 후 다시 시도해주세요.'), { status: 503 });
      });
      requireGame(entered, '이번 라운드에 참가한 지갑만 채굴할 수 있습니다.', 409);
    }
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
        reward = rule(() => mineRock(state, body.mine, body.rock, randomInt(100)));
      } else rule(() => craftItem(state, body.item));
      save(wallet, state, lastClick);
      insertReceipt.run(wallet, route, body.id, reward, now());
      return { ...stateReply(wallet), reward };
    });
  }

  if (!read && route === '/api/economy/approval') {
    requireGame(
      contract &&
        issuer &&
        typeof body.contract === 'string' &&
        address.toLowerCase() === body.contract.toLowerCase(),
      '서버에 연결된 발사 컨트랙트를 사용해주세요.',
      503,
    );
    const { item, quantity, latitude, longitude, season } = body;
    requireGame(
      recipes.some((recipe) => recipe.id === item),
      '제작 가능한 미사일을 선택해주세요.',
    );
    requireGame(
      Number.isInteger(quantity) && quantity >= 1 && quantity <= maxLaunchQuantity,
      `한 번에 1개부터 ${maxLaunchQuantity}개까지 발사할 수 있습니다.`,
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
    // 지갑에서 취소한 발사는 같은 승인 번호로 다시 서명한다. 컨트랙트가 번호를 한 번만 받으므로 미사일이 복제되지 않는다.
    const retry = body.retry
      ? db
          .prepare(
            'SELECT * FROM reservation WHERE id = ? AND wallet = ? AND round = ? AND item = ? AND quantity = ? AND seen_used = 0',
          )
          .get(String(body.retry), wallet, rounds.tag(), item, quantity)
      : null;
    requireGame(
      !body.retry || retry,
      '취소한 발사가 이미 정산되었습니다. 보유 수량을 확인한 뒤 다시 발사해주세요.',
      410,
    );
    requireGame(
      retry || readState(wallet).items[item] >= quantity,
      '발사할 미사일이 부족합니다.',
      409,
    );
    requireGame(allowApproval(wallet), '잠시 후 다시 발사해주세요.', 429);
    requireGame(
      allowServerRpc(),
      '요청이 많습니다. 잠시 후 다시 시도해주세요.',
      429,
    );
    const [info, current, block] = await Promise.all([
      contractInfo(),
      contract.currentSeason(),
      provider.getBlock('latest'),
    ]);
    requireGame(
      info.chainId === BigInt(chainId) && info.signer === issuer.address && block,
      '발사 서버 설정을 확인해주세요.',
      503,
    );
    // V4 공유 방어 컨트랙트에만 승인을 발급한다.
    requireGame(info.version === 4n, 'V4 공유 방어 컨트랙트를 서버에 설정해주세요.', 503);
    requireGame(
      info.maxQuantity === BigInt(maxLaunchQuantity),
      '여러 개 발사를 지원하는 컨트랙트를 다시 배포해주세요.',
      503,
    );
    rounds.observe(current);
    requireGame(
      current === BigInt(season) && rounds.number() === current,
      '시즌이 변경되었습니다. 다시 확인해주세요.',
      409,
    );
    const opts = { blockTag: block.number };
    // 아직 사용이 확인되지 않았고 만료되지 않은 승인만 최신 블록에서 다시 확인한다.
    const open = db
      .prepare(
        'SELECT id FROM reservation WHERE wallet = ? AND contract = ? AND seen_used = 0 AND deadline >= ?',
      )
      .all(wallet, address, block.timestamp);
    if (retry && !open.some((row) => row.id === retry.id)) open.push(retry);
    const [contest, round, joined, used] = await Promise.all([
      contract.contests(season, opts),
      contract.seasons(season, opts),
      contract.joined(season, wallet, opts),
      Promise.all(open.map((row) => contract.usedApproval(row.id, opts))),
    ]);
    requireGame(contest.phase === 1n && BigInt(block.timestamp) < round.startedAt + info.duration &&
      joined, '진행 중인 라운드에 참가했는지 확인해주세요.', 409);
    const approval = {
      player: wallet,
      item,
      quantity,
      latitude,
      longitude,
      season,
      // 먼저 발급한 서명이 유효한 동안 예약이 풀리지 않도록 기한은 줄이지 않는다.
      deadline: Math.max(
        block.timestamp + authorizationSeconds,
        retry?.deadline ?? 0,
      ),
      id: retry?.id ?? '0x' + randomBytes(32).toString('hex'),
    };
    const signature = await issuer.signTypedData(
      {
        name: 'EARTHFALL',
        version: info.version.toString(),
        chainId,
        verifyingContract: address,
      },
      approvalTypes,
      approval,
    );
    const markUsed = db.prepare('UPDATE reservation SET seen_used = 1 WHERE id = ?');
    open.forEach((row, i) => used[i] && markUsed.run(row.id));
    return transaction(() => {
      requireGame(rounds.number() === current, '시즌이 변경되었습니다. 다시 확인해주세요.', 409);
      // 조회하는 동안 같은 지갑의 다른 요청이 승인을 받았을 수 있으므로 트랜잭션 안에서 다시 센다.
      const pending = db
        .prepare(
          'SELECT count(*) AS count FROM reservation WHERE wallet = ? AND contract = ? AND seen_used = 0 AND deadline >= ? AND id != ?',
        )
        .get(wallet, address, block.timestamp, approval.id).count;
      requireGame(
        pending < pendingLimit,
        '처리 중인 발사가 끝난 뒤 다시 발사해주세요.',
        429,
      );
      if (retry) {
        const renewed = db
          .prepare(
            'UPDATE reservation SET deadline = ? WHERE id = ? AND deadline = ? AND round = ? AND seen_used = 0',
          )
          .run(approval.deadline, retry.id, retry.deadline, rounds.tag());
        requireGame(
          renewed.changes === 1,
          '취소한 발사가 이미 정산되었습니다. 보유 수량을 확인한 뒤 다시 발사해주세요.',
          410,
        );
        return { ...stateReply(wallet), approval, signature };
      }
      const state = readState(wallet);
      requireGame(state.items[item] >= quantity, '발사할 미사일이 부족합니다.', 409);
      state.items[item] -= quantity;
      save(wallet, state);
      db.prepare(
        'INSERT INTO reservation (id, wallet, item, contract, deadline, round, quantity) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ).run(approval.id, wallet, item, address, approval.deadline, rounds.tag(), quantity);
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
