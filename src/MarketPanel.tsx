import { useEffect, useRef, useState } from 'react';
import { BrowserProvider, Contract, formatEther, parseEther } from 'ethers';
import { errorMessage, signer, walletProvider, SEPOLIA } from './chain';
import { economyRequest, type EconomyReply } from './economy-api';
import { recipes } from './economy.mjs';
import { marketFeeBps } from './market.mjs';
import artifact from './generated/EarthfallMarket.json';

type Listing = {
  id: string;
  seller: string;
  item: number;
  price: string;
  deadline: number;
};
type Offer = Listing & { signature: string };
type Sale = Listing & { buyer: string; soldAt: number };
type Board = {
  address: string;
  synced: boolean;
  active: Offer[];
  recent: Sale[];
};

const sameAddress = (a: string, b: string) =>
  a.toLowerCase() === b.toLowerCase();
const walletLabel = (wallet: string) =>
  wallet.slice(0, 6) + '…' + wallet.slice(-4);
const itemName = (id: number) =>
  recipes.find((recipe) => recipe.id === id)?.name ?? String(id);
const ether = (wei: string | bigint) => formatEther(wei) + ' Sepolia ETH';

function lowestPrice(offers: Offer[], item: number, excludedWallet = '') {
  let lowest: bigint | null = null;
  for (const offer of offers) {
    if (offer.item !== item || sameAddress(offer.seller, excludedWallet))
      continue;
    const price = BigInt(offer.price);
    if (lowest === null || price < lowest) lowest = price;
  }
  return lowest;
}

type Props = {
  wallet: string;
  token: string | null;
  onAuthenticate: () => void;
  authenticationBusy: boolean;
  /** 현재 라운드 참가 여부. 라운드를 아직 조회하지 못했으면 undefined다. */
  joined: boolean | undefined;
};

export default function MarketPanel({
  wallet,
  token,
  onAuthenticate,
  authenticationBusy,
  joined,
}: Props) {
  const [board, setBoard] = useState<Board | null>(null);
  const [stock, setStock] = useState<EconomyReply | null>(null);
  const [proceeds, setProceeds] = useState<bigint | null>(null);
  const [item, setItem] = useState(0);
  const [price, setPrice] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [syncError, setSyncError] = useState('');
  const [stockError, setStockError] = useState('');
  const [hash, setHash] = useState('');
  const [hidden, setHidden] = useState<Record<string, number>>({});
  const [selected, setSelected] = useState<Offer | null>(null);
  const lock = useRef(false);
  const listingDialog = useRef<HTMLDialogElement>(null);
  const generation = useRef(0);
  const request = useRef<{ key: string; id: string } | null>(null);
  const walletRef = useRef(wallet);
  const tokenRef = useRef(token);
  walletRef.current = wallet;
  tokenRef.current = token;

  async function refresh(current = generation.current) {
    await Promise.all([refreshStock(current), refreshBoard(current)]);
  }

  async function refreshStock(current: number) {
    if (!token) return;
    try {
      const next = await economyRequest<EconomyReply>('state', undefined, token);
      if (current !== generation.current) return;
      setStock(next);
      setStockError('');
    } catch (error) {
      if (current !== generation.current) return;
      setStock(null);
      setStockError(errorMessage(error));
    }
  }

  async function refreshBoard(current: number) {
    const data = await economyRequest<Board>('market');
    if (current !== generation.current) return;
    setBoard(data);
    setSyncError('');
    if (wallet && data.address && window.ethereum) {
      try {
        const provider = new BrowserProvider(walletProvider());
        if ((await provider.getNetwork()).chainId !== SEPOLIA) {
          if (current === generation.current) setProceeds(null);
          return;
        }
        const value = await new Contract(
          data.address,
          artifact.abi,
          provider,
        ).proceeds(wallet);
        if (current === generation.current) setProceeds(value);
      } catch {
        if (current === generation.current) setProceeds(null);
      }
    }
  }

  useEffect(() => {
    generation.current++;
    setStock(null);
    setStockError('');
    setProceeds(null);
    setSelected(null);
    let polling = false;
    const update = () => {
      if (polling || lock.current) return;
      polling = true;
      const current = generation.current;
      void refresh(current)
        .catch(() => {
          if (current === generation.current)
            setSyncError('경매장 목록을 갱신하지 못했습니다.');
        })
        .finally(() => {
          polling = false;
        });
    };
    update();
    const timer = setInterval(update, 6000);
    return () => {
      generation.current++;
      clearInterval(timer);
    };
  }, [wallet, token]);

  async function run(operation: () => Promise<void>) {
    if (lock.current || authenticationBusy) return;
    lock.current = true;
    const current = ++generation.current;
    setBusy(true);
    setHash('');
    setNotice('');
    try {
      await operation();
    } catch (error) {
      const code = (error as { code?: string }).code;
      setNotice(
        code === 'INSUFFICIENT_FUNDS'
          ? '거래 금액과 가스비를 지불할 Sepolia ETH가 부족합니다.'
          : errorMessage(error),
      );
    } finally {
      lock.current = false;
      setBusy(false);
      // Polling resumes even if the transaction or refresh failed.
      if (
        current === generation.current &&
        walletRef.current === wallet &&
        tokenRef.current === token
      )
        void refresh(current).catch(() => {});
    }
  }

  let priceWei: bigint | null = null;
  try {
    const parsed = parseEther(price);
    if (parsed > 0n && parsed < 1n << 96n) priceWei = parsed;
  } catch {}
  const active =
    board?.active.filter((offer) => (hidden[offer.id] ?? 0) <= Date.now()) ??
    [];
  const lowest = lowestPrice(active, item, wallet);
  const lowestByItem = new Map<number, bigint>();
  for (const offer of active) {
    const price = BigInt(offer.price);
    const previous = lowestByItem.get(offer.item);
    if (previous === undefined || price < previous)
      lowestByItem.set(offer.item, price);
  }
  const selectedOpen = active.some((offer) => offer.id === selected?.id);
  const ready = !!board?.address && board.synced && !syncError;
  const disabled = busy || authenticationBusy;

  const list = () =>
    run(async () => {
      if (!token || !ready || priceWei === null) return;
      const key = [wallet, item, priceWei].join(':');
      if (request.current?.key !== key)
        request.current = { key, id: crypto.randomUUID() };
      await economyRequest(
        'market/list',
        { item, price: priceWei.toString(), requestId: request.current.id },
        token,
      );
      request.current = null;
      setPrice('');
      listingDialog.current?.close();
      setNotice('미사일 1개를 예약하고 매물을 등록했습니다.');
    });

  const trade = (action: 'buy' | 'cancel' | 'withdraw', offer?: Offer) =>
    run(async () => {
      if (
        !board?.address ||
        !wallet ||
        (action !== 'withdraw' && (!ready || !offer))
      )
        return;
      const writer = await signer();
      const actualWallet = await writer.getAddress();
      if (
        !sameAddress(actualWallet, wallet) ||
        !sameAddress(actualWallet, walletRef.current)
      )
        throw new Error('연결된 지갑이 변경되었습니다.');
      const market = new Contract(board.address, artifact.abi, writer);
      try {
        const tx =
          action === 'withdraw'
            ? await market.withdraw()
            : action === 'cancel'
              ? await market.cancel(offer, offer!.signature)
              : await market.buy(offer, offer!.signature, {
                  value: BigInt(offer!.price),
                });
        setHash(tx.hash);
        const receipt = await tx.wait();
        if (!receipt || receipt.status !== 1)
          throw new Error('거래가 처리되지 않았습니다.');
        if (offer)
          setHidden((entries) => ({
            ...entries,
            [offer.id]: Date.now() + 30000,
          }));
        if (action === 'withdraw') setProceeds(0n);
        setNotice(
          action === 'buy'
            ? '결제 완료. 체인 확정 후 보유량과 최근 판매 내역에 반영됩니다.'
            : action === 'cancel'
              ? '취소 완료. 체인 확정 후 미사일을 돌려받습니다.'
              : '판매 대금을 출금했습니다.',
        );
      } catch (error) {
        const reason = (error as { revert?: { name?: string } }).revert?.name;
        if (reason === 'Unavailable') {
          if (offer)
            setHidden((entries) => ({
              ...entries,
              [offer.id]: Date.now() + 30000,
            }));
          throw new Error('이미 팔렸거나 취소 또는 만료된 매물입니다.');
        }
        throw error;
      } finally {
        setSelected(null);
      }
    });

  return (
    <section className="panel economy-panel market-panel">
      <h1>경매장</h1>
      <p>
        Sepolia 즉시 구매 · 미사일 1개 단위 · 판매 수수료 {marketFeeBps / 100}%
      </p>
      <p>
        미사일은 이번 라운드에서만 쓸 수 있습니다. 라운드가 끝나면 산 미사일과 팔리지 않은 매물이 모두 사라집니다.
      </p>
      {syncError && <p role="status">{syncError}</p>}
      {board && !board.address && (
        <p>경매장 컨트랙트가 연결되면 판매와 구매를 이용할 수 있습니다.</p>
      )}
      {!!board?.address && !ready && <p>거래 상태를 동기화하고 있습니다.</p>}
      {notice && <p role="status">{notice}</p>}
      {hash && (
        <a
          href={'https://sepolia.etherscan.io/tx/' + hash}
          target="_blank"
          rel="noreferrer"
        >
          거래 확인
        </a>
      )}
      <div className="market-list-heading">
        <h2>판매 중</h2>
        <button type="button" className="secondary-button" disabled={disabled} onClick={() => listingDialog.current?.showModal()}>
          + 상품 등록
        </button>
      </div>
      {!active.length && <p>판매 중인 매물이 없습니다.</p>}
      <div className="market-list">
        {active.map((offer) => {
          const own = sameAddress(offer.seller, wallet);
          const isLowest = lowestByItem.get(offer.item) === BigInt(offer.price);
          return (
            <article className="item-card market-row" key={offer.id}>
              <div>
                <strong>{itemName(offer.item)} 1개</strong>
                <small>판매자 {walletLabel(offer.seller)}</small>
              </div>
              <div>
                <strong>{ether(offer.price)}</strong>
                {isLowest && <small>현재 기종 최저가</small>}
              </div>
              <button
                className="secondary-button"
                disabled={disabled || !ready || !wallet}
                onClick={() =>
                  own ? void trade('cancel', offer) : setSelected(offer)
                }
              >
                {own ? '등록 취소' : '구매'}
              </button>
            </article>
          );
        })}
      </div>
      {selected && (
        <div
          className="item-card recipe-card"
          role="group"
          aria-label="구매 확인"
        >
          <strong>
            {itemName(selected.item)} 1개 · {ether(selected.price)}
          </strong>
          <p>MetaMask에서 금액과 가스비를 확인하세요.</p>
          <p>
            {joined === false
              ? '아직 이번 라운드에 참가하지 않았습니다. 참가하지 않으면 산 미사일을 발사할 수 없습니다.'
              : '이번 라운드가 끝나면 쓰지 않은 미사일은 사라집니다.'}
          </p>
          {!selectedOpen && <p role="status">판매가 끝난 매물입니다.</p>}
          <div className="button-row">
            <button
              className="secondary-button"
              disabled={disabled || !ready || !selectedOpen}
              onClick={() => void trade('buy', selected)}
            >
              지갑에서 구매 확인
            </button>
            <button
              className="secondary-button"
              disabled={disabled}
              onClick={() => setSelected(null)}
            >
              닫기
            </button>
          </div>
        </div>
      )}
      <div className="market-actions">
        <div className="item-card recipe-card">
          <h2>판매 대금</h2>
          <p>{wallet ? walletLabel(wallet) : '지갑 연결 필요'}</p>
          <strong>
            {proceeds === null ? 'Sepolia 지갑에서 확인' : ether(proceeds)}
          </strong>
          <button
            className="secondary-button"
            disabled={disabled || !wallet || !board?.address || proceeds === 0n}
            onClick={() => void trade('withdraw')}
          >
            판매 대금 출금
          </button>
        </div>
      </div>
      <dialog
        ref={listingDialog}
        className="modal"
        aria-labelledby="market-listing-title"
        onCancel={(event) => { if (busy) event.preventDefault(); }}
        onClick={(event) => {
          if (event.target === event.currentTarget && !busy) event.currentTarget.close();
        }}
      >
        <div className="modal-head">
          <h2 id="market-listing-title">상품 등록</h2>
          <button type="button" className="secondary-button" disabled={busy} onClick={() => listingDialog.current?.close()}>닫기</button>
        </div>
        <div className="modal-body">
          {(!token || stockError) && (
            <button type="button" className="secondary-button" disabled={disabled} onClick={onAuthenticate}>
              {stockError ? '지갑으로 인벤토리 다시 열기' : '지갑으로 판매 인벤토리 열기'}
            </button>
          )}
          {stockError && <p role="status">{stockError}</p>}
          {token && !stock && !stockError && <p role="status">인벤토리 불러오는 중…</p>}
          {notice && <p role="status">{notice}</p>}
          <form
            className="item-card recipe-card"
            onSubmit={(event) => {
              event.preventDefault();
              void list();
            }}
          >
            <label className="field">
              미사일
              <select
                value={item}
                onChange={(event) => setItem(Number(event.target.value))}
              >
                {recipes.map((recipe) => (
                  <option key={recipe.id} value={recipe.id}>
                    {recipe.name}{stock ? ` · 보유 ${stock.state.items[recipe.id] ?? 0}개` : ''}
                  </option>
                ))}
              </select>
            </label>
            <p>
              다른 판매자의 최저가{' '}
              {lowest === null ? '· 판매 중인 매물 없음' : '· ' + ether(lowest)}
            </p>
            <label className="field">
              판매 가격 (Sepolia ETH)
              <input
                value={price}
                inputMode="decimal"
                placeholder="0.001"
                onChange={(event) => setPrice(event.target.value)}
              />
            </label>
            {priceWei !== null && (
              <p>
                예상 수령액{' '}
                {ether(priceWei - (priceWei * BigInt(marketFeeBps)) / 10000n)}
              </p>
            )}
            <button
              className="secondary-button"
              disabled={
                disabled ||
                !ready ||
                !token ||
                !stock?.state.items[item] ||
                priceWei === null
              }
            >
              이번 라운드 동안 판매 등록
            </button>
          </form>
        </div>
      </dialog>
      <h2>최근 판매</h2>
      {!board?.recent.length && <p>확정된 판매 내역이 없습니다.</p>}
      <div className="market-list">
        {board?.recent.map((sale) => (
          <article className="item-card market-row" key={sale.id}>
            <div>
              <strong>{itemName(sale.item)} 1개</strong>
              <small>
                {walletLabel(sale.seller)} → {walletLabel(sale.buyer)}
              </small>
            </div>
            <strong>{ether(sale.price)}</strong>
            <time dateTime={new Date(sale.soldAt * 1000).toISOString()}>
              {new Date(sale.soldAt * 1000).toLocaleString('ko-KR')}
            </time>
          </article>
        ))}
      </div>
    </section>
  );
}
