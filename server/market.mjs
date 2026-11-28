import { Contract, getAddress, id } from 'ethers';
import { listingLifetime, listingTypes, marketFeeBps } from '../src/market.mjs';
import { recipes } from '../src/economy.mjs';
import { readFileSync } from 'node:fs';

const artifact = JSON.parse(
  readFileSync(
    new URL('../src/generated/EarthfallMarket.json', import.meta.url),
  ),
);
const chainId = 11155111;
const maxPrice = (1n << 96n) - 1n;

export function createMarket({
  db,
  provider,
  issuer,
  readState,
  save,
  transaction,
  requireGame,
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

  const insert = db.prepare(
    'INSERT INTO market_listing (id, contract, seller, item, price, deadline, signature, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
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
  let snapshot = { timestamp: 0, unavailable: new Set(), updated: 0 };
  let syncing;

  const listing = ({ id, seller, item, price, deadline }) => ({
    id,
    seller,
    item,
    price,
    deadline,
  });

  async function sync() {
    if (!provider) return;
    if (syncing) return syncing;
    syncing = (async () => {
      const rows = active.all();
      if (!address && !rows.length) return;
      const [network, finalized, latest] = await Promise.all([
        provider.getNetwork(),
        provider.getBlock('finalized'),
        provider.getBlock('latest'),
      ]);
      if (network.chainId !== BigInt(chainId) || !finalized || !latest)
        throw new Error('Sepolia market blocks unavailable');
      const unavailable = new Set();
      // Active rows are the durable reconciliation queue, including after a server restart.
      for (let start = 0; start < rows.length; start += 20) {
        const results = await Promise.all(
          rows.slice(start, start + 20).map(async (row) => {
            const c = new Contract(row.contract, artifact.abi, provider);
            // A listing cannot be created until its contract already exists on the current head.
            // Before deployment is finalized, there is no finalized sale to reconcile.
            const head = await c.settlements(row.id, {
              blockTag: latest.number,
            });
            if (head.status !== 0n || row.deadline < latest.timestamp)
              unavailable.add(row.id);
            if (head.status === 0n && row.deadline >= finalized.timestamp)
              return null;
            if (
              (await provider.getCode(row.contract, finalized.number)) === '0x'
            )
              return null;
            const result = await c.settlements(row.id, {
              blockTag: finalized.number,
            });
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
          }),
        );
        transaction(() => {
          for (const result of results) {
            if (!result) continue;
            const { row, status, buyer, time } = result;
            if (settle.run(status, buyer, time, row.id).changes !== 1) continue;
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

  async function list(wallet, body) {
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
    const [network, signer, fee, head] = await Promise.all([
      provider.getNetwork(),
      market.listingSigner(),
      market.FEE_BPS(),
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
      deadline: head.timestamp + listingLifetime,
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
      );
      return { id: data.id };
    });
  }

  return { board, list, sync, stop: () => clearInterval(timer) };
}
