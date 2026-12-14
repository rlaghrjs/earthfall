import { Contract, Interface, getAddress, id } from 'ethers';
import { listingTypes, marketFeeBps } from '../src/market.mjs';
import { recipes } from '../src/economy.mjs';
import { readFileSync } from 'node:fs';

const artifact = JSON.parse(
  readFileSync(
    new URL('../src/generated/EarthfallMarket.json', import.meta.url),
  ),
);
const chainId = 11155111;
const maxPrice = (1n << 96n) - 1n;
const marketInterface = new Interface(artifact.abi);
// 여러 조회를 호출 한 번으로 묶는 공용 컨트랙트다. Sepolia를 포함한 대부분의 체인에서 주소가 같다.
export const multicallAddress = '0xcA11bde05977b3631167028862bE2a173976CA11';
const multicallAbi = [
  'function aggregate3((address target, bool allowFailure, bytes callData)[] calls) view returns ((bool success, bytes returnData)[])',
];
const batchSize = 200;

export function createMarket({
  db,
  provider,
  issuer,
  readState,
  save,
  transaction,
  requireGame,
  rounds,
  saleDeadline,
}) {
  const address = process.env.EARTHFALL_MARKET
    ? getAddress(process.env.EARTHFALL_MARKET)
    : '';
  const market =
    address && provider ? new Contract(address, artifact.abi, provider) : null;
  db.exec(`
    CREATE TABLE IF NOT EXISTS market_listing (
      id TEXT PRIMARY KEY, contract TEXT NOT NULL, seller TEXT NOT NULL,
      item INTEGER NOT NULL, price TEXT NOT NULL, deadline INTEGER NOT NULL,
      signature TEXT NOT NULL, created INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'active',
      buyer TEXT, sold_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS market_by_status ON market_listing(contract, status, created);
  `);
  // 매물은 등록한 라운드에서만 팔 수 있다. 라운드가 끝나면 미사일을 판매자나 구매자에게 주지 않는다.
  if (!db.prepare('PRAGMA table_info(market_listing)').all().some((column) => column.name === 'round'))
    db.exec('ALTER TABLE market_listing ADD COLUMN round TEXT');

  const insert = db.prepare(
    'INSERT INTO market_listing (id, contract, seller, item, price, deadline, signature, created, round) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  const byId = db.prepare('SELECT * FROM market_listing WHERE id = ?');
  const active = db.prepare(
    "SELECT * FROM market_listing WHERE status = 'active' ORDER BY created DESC, id",
  );
  const settle = db.prepare(
    "UPDATE market_listing SET status = ?, buyer = ?, sold_at = ? WHERE id = ? AND status = 'active'",
  );
  const recent = db.prepare(
    "SELECT * FROM market_listing WHERE contract = ? AND status = 'sold' ORDER BY sold_at DESC, id LIMIT 40",
  );
  const multicall = provider
    ? new Contract(multicallAddress, multicallAbi, provider)
    : null;
  let marketInfo;
  // 네트워크, 서명자와 수수료는 배포 후 바뀌지 않으므로 한 번만 읽고, 실패하면 다음에 다시 읽는다.
  const readMarketInfo = () =>
    (marketInfo ??= Promise.all([
      provider.getNetwork(),
      market.listingSigner(),
      market.FEE_BPS(),
    ]).catch((error) => {
      marketInfo = undefined;
      throw error;
    }));
  let snapshot = { timestamp: 0, unavailable: new Set(), updated: 0 };
  let syncing;

  const listing = ({ id, seller, item, price, deadline }) => ({
    id,
    seller,
    item,
    price,
    deadline,
  });

  // 매물 순서대로 정산 상태를 돌려준다. 그 블록에 컨트랙트가 없거나 조회에 실패한 매물은 null이다.
  async function settlementsAt(rows, blockTag) {
    if (!rows.length) return [];
    const results = await multicall.aggregate3(
      rows.map((row) => ({
        target: row.contract,
        allowFailure: true,
        callData: marketInterface.encodeFunctionData('settlements', [row.id]),
      })),
      { blockTag },
    );
    return results.map(({ success, returnData }) =>
      success && returnData !== '0x'
        ? marketInterface.decodeFunctionResult('settlements', returnData)
        : null,
    );
  }

  async function sync() {
    if (!provider) return;
    if (syncing) return syncing;
    syncing = (async () => {
      const rows = active.all();
      if (!address && !rows.length) return;
      await rounds.refresh();
      const [network, finalized, latest] = await Promise.all([
        provider.getNetwork(),
        provider.getBlock('finalized'),
        provider.getBlock('latest'),
      ]);
      if (network.chainId !== BigInt(chainId) || !finalized || !latest)
        throw new Error('Sepolia market blocks unavailable');
      const unavailable = new Set();
      // Active rows are the durable reconciliation queue, including after a server restart.
      for (let start = 0; start < rows.length; start += batchSize) {
        const batch = rows.slice(start, start + batchSize);
        const heads = await settlementsAt(batch, latest.number);
        const ended = batch.filter((row, i) => {
          const head = heads[i];
          if (head?.status !== 0n || row.deadline < latest.timestamp)
            unavailable.add(row.id);
          return (
            head && (head.status !== 0n || row.deadline < finalized.timestamp)
          );
        });
        // 확정 블록에서 확인된 결과만 재고에 반영한다.
        const settled = await settlementsAt(ended, finalized.number);
        const results = ended.map((row, i) => {
          const result = settled[i];
          if (!result) return null;
          if (result.status === 1n)
            return {
              row,
              status: 'sold',
              buyer: result.buyer,
              time: Number(result.timestamp),
            };
          if (result.status === 2n)
            return { row, status: 'cancelled', buyer: null, time: null };
          return row.deadline < finalized.timestamp
            ? { row, status: 'expired', buyer: null, time: null }
            : null;
        });
        transaction(() => {
          for (const result of results) {
            if (!result) continue;
            const { row, status, buyer, time } = result;
            if (settle.run(status, buyer, time, row.id).changes !== 1) continue;
            if (row.round !== rounds.tag()) continue;
            const wallet = buyer ?? row.seller;
            const inventory = readState(wallet);
            inventory.items[row.item]++;
            save(wallet, inventory);
          }
        });
      }
      snapshot = {
        timestamp: latest.timestamp,
        unavailable,
        updated: Date.now(),
      };
    })().finally(() => {
      syncing = undefined;
    });
    return syncing;
  }

  let timer;
  if (provider) {
    const tick = () =>
      sync().catch((error) =>
        console.error('Market reconciliation:', error.code ?? error.name),
      );
    timer = setInterval(tick, 12000).unref();
    void tick();
  }

  function board() {
    if (market && Date.now() - snapshot.updated >= 12000)
      void sync().catch(() => {});
    return {
      address: market && issuer ? address : '',
      synced: !!snapshot.updated && Date.now() - snapshot.updated < 30000,
      active: active
        .all()
        .filter(
          (row) =>
            row.contract === address &&
            row.round === rounds.tag() &&
            row.deadline >= snapshot.timestamp &&
            !snapshot.unavailable.has(row.id),
        )
        .map((row) => ({ ...listing(row), signature: row.signature })),
      recent: recent.all(address).map((row) => ({
        ...listing(row),
        buyer: row.buyer,
        soldAt: row.sold_at,
      })),
    };
  }

  async function list(wallet, body, limit = () => {}) {
    requireGame(market && issuer, '경매장 서버 설정을 확인해주세요.', 503);
    const { item, price, requestId } = body;
    requireGame(
      typeof requestId === 'string' && /^[a-f0-9-]{36}$/i.test(requestId),
      '등록 요청 식별자를 확인해주세요.',
    );
    requireGame(
      recipes.some((recipe) => recipe.id === item),
      '판매할 미사일을 확인해주세요.',
    );
    requireGame(
      typeof price === 'string' &&
        /^[1-9][0-9]{0,28}$/.test(price) &&
        BigInt(price) <= maxPrice,
      '판매 가격을 확인해주세요.',
    );
    const listingId = id(address + ':' + wallet + ':' + requestId);
    const response = (row) => {
      requireGame(
        row.item === item && row.price === price,
        '등록 요청이 이미 처리되었습니다.',
        409,
      );
      return { id: row.id };
    };
    const existing = byId.get(listingId);
    if (existing) return response(existing);
    requireGame(
      readState(wallet).items[item] > 0,
      '등록할 미사일이 부족합니다.',
      409,
    );
    limit();
    const round = rounds.tag();
    const [[network, signer, fee], head] = await Promise.all([
      readMarketInfo(),
      provider.getBlock('latest'),
    ]);
    requireGame(
      network.chainId === BigInt(chainId) &&
        signer === issuer.address &&
        fee === BigInt(marketFeeBps) &&
        head,
      '경매장 컨트랙트 설정을 확인해주세요.',
      503,
    );
    const data = {
      id: listingId,
      seller: wallet,
      item,
      price,
      deadline: await saleDeadline(head),
    };
    const signature = await issuer.signTypedData(
      {
        name: 'EARTHFALL Market',
        version: '1',
        chainId,
        verifyingContract: address,
      },
      listingTypes,
      data,
    );
    return transaction(() => {
      const previous = byId.get(listingId);
      if (previous) return response(previous);
      requireGame(rounds.tag() === round, '라운드가 바뀌었습니다. 다시 확인해주세요.', 409);
      const stock = readState(wallet);
      requireGame(stock.items[item] > 0, '등록할 미사일이 부족합니다.', 409);
      stock.items[item]--;
      save(wallet, stock);
      insert.run(
        data.id,
        address,
        wallet,
        item,
        price,
        data.deadline,
        signature,
        head.timestamp,
        round,
      );
      return { id: data.id };
    });
  }

  return { board, list, sync, stop: () => clearInterval(timer) };
}
