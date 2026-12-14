import MarketPanel from './MarketPanel';
import EconomyPanel, { Inventory } from './EconomyPanel';
import { maxLaunchQuantity, recipes } from './economy.mjs';
import {
  authenticateEconomy,
  economyRequest,
  requestApproval,
  type EconomyReply,
} from './economy-api';
import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  Globe2,
  Wallet,
  ChevronDown,
  Crosshair,
  Plus,
  Minus,
  RotateCcw,
  Pause,
  Play,
  Settings2,
  ArrowUpRight,
  X,
  Flame,
  Radio,
  TowerControl,
  Info,
  ExternalLink,
  Check,
  LoaderCircle,
  Target,
  Box,
  Clock,
  ChevronRight,
} from 'lucide-react';
import { isAddress } from 'ethers';
import Globe, { type GlobeHandle } from './Globe';
import ApproachView from './ApproachView';
import DefenseContest from './DefenseContest';
import Modal from './Modal';
import { useImpacts } from './useImpacts';
import {
  ITEMS,
  type State,
  type RecordEntry,
} from './domain.mjs';
import {
  connect,
  SEPOLIA_CHAIN_HEX,
  readChain,
  writeChain,
  deploy,
  errorMessage,
  type Config,
} from './chain';
const CONFIG_KEY = 'earthfall.config.v1';
const renderedImpacts = 300;
function loadConfig(): Config {
  try {
    return {
      ...{ address: '', rpc: '' },
      ...JSON.parse(localStorage.getItem(CONFIG_KEY) || '{}'),
    };
  } catch {
    return { address: '', rpc: '' };
  }
}
const short = (a: string) =>
  `${a.slice(0, 6)}…${a.slice(-4)}`;
function ItemIcon({ id, size = 24 }: { id: number; size?: number }) {
  return id === 1 ? (
    <Flame size={size} />
  ) : (
    <Crosshair size={size} />
  );
}
function coord(v: number, lat: boolean) {
  return `${Math.abs(v).toFixed(4)}° ${lat ? (v >= 0 ? 'N' : 'S') : v >= 0 ? 'E' : 'W'}`;
}
export default function App() {
  const [config, setConfig] = useState<Config>(loadConfig);
  const [draft, setDraft] = useState<Config>(loadConfig);
  const [live, setLive] = useState<State | null>(null);
  const [account, setAccount] = useState('');
  const [network, setNetwork] = useState('');

  const [selected, setSelected] = useState({ lat: 37.5665, lon: 126.978 });
  const [item, setItem] = useState(0);
  const [rotating, setRotating] = useState(
    !window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  );
  const [now, setNow] = useState(Date.now());
  const [modal, setModal] = useState<
    'settings' | 'history' | 'drop' | 'help' | null
  >(null);
  const [historyTab, setHistoryTab] = useState<'all' | 'mine' | 'seasons'>(
    'all',
  );

  const [busy, setBusy] = useState('');
  const [hash, setHash] = useState('');
  const [notice, setNotice] = useState<{
    text: string;
    kind: 'ok' | 'error' | 'info';
  } | null>(null);
  const [syncError, setSyncError] = useState('');
  const [loadingServerConfig, setLoadingServerConfig] = useState(true);
  const [admin, setAdmin] = useState('');
  const [syncedAt, setSyncedAt] = useState(0);

  const globe = useRef<GlobeHandle>(null);
  const actionLock = useRef(false);
  const view = live;
  const currentItem = ITEMS[item];

  const [tab, setTab] = useState<'main' | 'mine' | 'craft' | 'market'>('main');
  const { flash, play } = useImpacts(live?.history ?? null, tab === 'main');
  const [simulatorView, setSimulatorView] = useState<'aim' | 'approach'>('aim');
  const [session, setSession] = useState<{
    wallet: string;
    token: string;
  } | null>(null);
  const [liveEconomy, setLiveEconomy] = useState<EconomyReply | null>(null);
  const [reward, setReward] = useState<{ mineral: string } | null>(null);
  const economyRevision = useRef(0);
  // 지갑에서 취소해 전송하지 않은 발사 승인. 같은 미사일을 다시 쏠 때 이 번호를 사용한다.
  const [unsent, setUnsent] = useState<
    { id: string; item: number; quantity: number; wallet: string; contract: string }[]
  >([]);
  const [chosenQuantity, setChosenQuantity] = useState(1);
  useEffect(() => {
    if (!reward) return;
    const timeout = window.setTimeout(() => {
      setReward((current) => (current === reward ? null : current));
    }, 2000);
    return () => window.clearTimeout(timeout);
  }, [reward]);
  // 화면 표시만 가른다. 설정은 이 브라우저에만 저장되므로 다른 사용자에게 영향을 주지 않는다.
  const isAdmin = !!admin && account.toLowerCase() === admin.toLowerCase();
  const sepoliaConnected = !!account && !!window.ethereum?.isMetaMask && network === SEPOLIA_CHAIN_HEX;
  const authenticated = sepoliaConnected && session?.wallet.toLowerCase() === account.toLowerCase() ? session : null;
  const economy = authenticated ? (liveEconomy?.state ?? null) : null;
  const retry =
    authenticated && liveEconomy?.pending
      ? unsent.find(
          (shot) =>
            shot.item === item &&
            shot.wallet === authenticated.wallet &&
            shot.contract === config.address,
        )
      : undefined;
  const currentDamage = currentItem.damage;
  const durability = live ? Math.max(0, live.limit - live.season.damage) : Infinity;
  // 운석을 파괴하고도 남는 미사일은 낭비되므로 필요한 개수까지만 고를 수 있다.
  const maxQuantity = Math.max(
    1,
    Math.min(maxLaunchQuantity, economy?.items[item] ?? 0, Math.ceil(durability / currentDamage)),
  );
  // 취소한 발사는 같은 승인을 다시 쓰므로 수량도 그대로다.
  const quantity = retry?.quantity ?? Math.min(chosenQuantity, maxQuantity);
  // 컨트랙트는 남은 내구도를 넘는 피해를 잘라서 기록하므로 확인 화면도 같은 값을 보여준다.
  const expectedDamage = Math.min(currentDamage * quantity, durability);
  const contest = live?.contest;
  const settled = !!contest && !contest.active && [3, 4].includes(contest.previousPhase);
  const result = contest?.active && live && now >= live.season.startedAt + live.duration
    ? 'time'
    : settled ? (contest.previousPhase === 4 ? 'damage' : 'time') : null;
  const displaySeason = settled ? live?.seasons[0] : view?.season;
  const duration = view?.duration ?? 43200000;
  const deadline = (displaySeason?.startedAt ?? now) + duration;
  const recruiting = !!contest && !contest.active;
  // 휴식이 끝나도 참가자가 없으면 컨트랙트가 첫 참가자를 기다린다.
  const waiting = recruiting && contest.entrants === 0 && now >= contest.recruitmentEnds;
  const clockDeadline = recruiting ? contest.recruitmentEnds : deadline;
  const tracking = simulatorView === 'approach';
  const roundRecords = useMemo(
    () =>
      view?.history.filter(
        (r) => r.action === 'drop' && r.season === displaySeason?.id,
      ) || [],
    [view, displaySeason?.id],
  );
  // 발사 횟수 제한이 없어 기록이 많아질 수 있으므로 지구본에는 최근 기록만 그린다. 기록은 최신순이다.
  const records = useMemo(() => roundRecords.slice(0, renderedImpacts), [roundRecords]);
  const damage = view && displaySeason
    ? Math.min(100, (displaySeason.damage / view.limit) * 100)
    : 0;
  const remaining = view
    ? Math.max(
        0,
        Math.ceil(
          (clockDeadline -
            now) / 1000,
        ),
      )
    : 0;
  const countdown = [
    Math.floor(remaining / 3600),
    Math.floor((remaining % 3600) / 60),
    remaining % 60,
  ]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');
  const notify = (text: string, kind: 'ok' | 'error' | 'info' = 'info') =>
    setNotice({ text, kind });
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (result === 'time') setSimulatorView('approach');
  }, [result]);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 8000);
    return () => clearTimeout(t);
  }, [notice]);
  // 지갑의 계정이나 네트워크가 바뀌면 기존 조회 결과를 비우고 새 연결 기준으로 다시 읽는다.
  useEffect(() => {
    const p = window.ethereum;
    if (!p) return;
    const a = (xs: string[]) => {
        setAccount(xs[0] || '');
        setLive(null);
      },
      c = (x: string) => {
        setNetwork(x);
        setLive(null);
      };
    p.request({ method: 'eth_accounts' })
      .then((x) => setAccount((x as string[])[0] || ''))
      .catch(() => {});
    p.request({ method: 'eth_chainId' })
      .then((x) => setNetwork(String(x)))
      .catch(() => {});
    p.on?.('accountsChanged', a);
    p.on?.('chainChanged', c);
    return () => {
      p.removeListener?.('accountsChanged', a);
      p.removeListener?.('chainChanged', c);
    };
  }, []);
  useEffect(() => {
    let stopped = false;
    void economyRequest<{ address: string; admin: string }>('config')
      .then(({ address, admin }) => {
        if (stopped) return;
        setAdmin(admin);
        if (!isAddress(address)) return;
        // 서버는 자신에게 설정된 컨트랙트에만 발사 승인을 발급하므로 브라우저에 저장된 주소보다 서버 주소를 우선한다.
        const useServer = (current: Config) =>
          current.address.toLowerCase() === address.toLowerCase()
            ? current
            : { ...current, address };
        setConfig(useServer);
        setDraft(useServer);
      })
      .catch(() => {})
      .finally(() => { if (!stopped) setLoadingServerConfig(false); });
    return () => { stopped = true; };
  }, []);
  // 이전 조회가 진행 중이면 다음 주기를 건너뛴다. 설정이 바뀌면 기존 요청의 결과를 무시한다.
  // 서버 주소를 확인하기 전에는 브라우저에 남은 이전 주소로 조회하지 않는다.
  useEffect(() => {
    if (loadingServerConfig || !config.address) return;
    let stopped = false,
      running = false;
    const sync = async () => {
      if (running) return;
      running = true;
      try {
        const state = await readChain(config, account);
        if (!stopped) {
          setLive(state);
          setSyncError('');
          setSyncedAt(Date.now());
        }
      } catch (e) {
        if (!stopped) setSyncError(errorMessage(e));
      } finally {
        running = false;
      }
    };
    void sync();
    const t = setInterval(sync, 15000);
    return () => {
      stopped = true;
      clearInterval(t);
    };
  }, [config, account, network, loadingServerConfig]);
  const connectWallet = async () => {
    try {
      setAccount(await connect());
      setNetwork(SEPOLIA_CHAIN_HEX);
      notify(
        '지갑을 연결했습니다. 공유 인벤토리는 지갑 서명으로 엽니다.',
        'ok',
      );
    } catch (e) {
      notify(errorMessage(e), 'error');
    }
  };
  // 잠금은 승인이나 저장이 끝나기 전에 같은 화면에서 요청이 중복 제출되는 것을 막는다.
  useEffect(() => {
    if (!authenticated) return;
    let stopped = false;
    let running = false;
    const refresh = async () => {
      if (running || actionLock.current) return;
      running = true;
      const revision = economyRevision.current;
      try {
        const next = await economyRequest<EconomyReply>(
          'state',
          undefined,
          authenticated.token,
        );
        if (!stopped && revision === economyRevision.current)
          setLiveEconomy(next);
      } catch (error) {
        if (!stopped && (error as { status?: number }).status === 401)
          setSession(null);
      } finally {
        running = false;
      }
    };
    void refresh();
    const timer = setInterval(refresh, 5000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [authenticated]);

  const authenticate = async () => {
    if (actionLock.current) return;
    actionLock.current = true;
    setBusy('지갑 서명 대기');
    try {
      const wallet = await connect();
      setNetwork(SEPOLIA_CHAIN_HEX);
      setAccount(wallet);
      const token = await authenticateEconomy(wallet);
      setLiveEconomy(
        await economyRequest<EconomyReply>('state', undefined, token),
      );
      setSession({ wallet, token });
    } catch (error) {
      notify(errorMessage(error), 'error');
    } finally {
      actionLock.current = false;
      setBusy('');
    }
  };

  const economyAction = async (
    action: 'mine' | 'craft',
    first: number,
    rock?: number,
  ) => {
    if (actionLock.current) return;
    actionLock.current = true;
    economyRevision.current++;
    setBusy('처리 중');
    try {
      let found: string | null | undefined;
      if (!authenticated) throw new Error('인벤토리 지갑 인증이 필요합니다.');
      const next = await economyRequest<EconomyReply>(
        action,
        {
          id: crypto.randomUUID(),
          ...(action === 'mine' ? { mine: first, rock } : { item: first }),
        },
        authenticated.token,
      );
      found = next.reward;
      setLiveEconomy(next);
      if (action === 'mine' && found) setReward({ mineral: found });
      if (action === 'craft') notify(ITEMS[first].name + ' 제작 완료', 'ok');
      return found;
    } catch (error) {
      // 채굴 속도 제한에 걸린 클릭은 알림 없이 무시한다.
      const tooFast =
        action === 'mine' && (error as { status?: number }).status === 429;
      if (!tooFast) notify(errorMessage(error), 'error');
    } finally {
      setBusy('');
      actionLock.current = false;
    }
  };

  const transact = async () => {
    if (actionLock.current || !view) return;
    actionLock.current = true;
    setHash('');
    economyRevision.current++;
    setBusy('발사 승인 요청 중');
    let unsentShot: (typeof unsent)[number] | null = null;
    const forget = (id: string) =>
      setUnsent((shots) => shots.filter((shot) => shot.id !== id));
    try {
      let effects: RecordEntry[];
      let ended: boolean;
      if (!authenticated) throw new Error('인벤토리 지갑 인증이 필요합니다.');
      const { approval, signature, state, pending } = await requestApproval(
        authenticated.token,
        config.address,
        item,
        quantity,
        selected,
        view.season.id,
        retry?.id,
      ).catch((error) => {
        if (retry && error.status === 410) forget(retry.id);
        throw error;
      });
      forget(approval.id);
      unsentShot = {
        id: approval.id,
        item,
        quantity,
        wallet: authenticated.wallet,
        contract: config.address,
      };
      setLiveEconomy({ state, pending });
      setBusy('지갑 승인 대기');
      effects = await writeChain(
        config,
        authenticated.wallet,
        approval,
        signature,
        (txHash) => {
          unsentShot = null;
          setHash(txHash);
          setBusy('블록 확인 대기');
        },
      );
      try {
        const next = await readChain(config, authenticated.wallet);
        ended = next.season.id !== view.season.id;
        setLive(next);
        setSyncedAt(Date.now());
        setSyncError('');
      } catch {
        setModal(null);
        setSyncError(
          '거래는 성공했습니다. 다음 조회에서 지구 상태가 갱신됩니다.',
        );
        notify('요격 거래 성공', 'ok');
        return;
      }
      if (effects[0]) play(effects[0]);
      setModal(null);
      // 남은 내구도보다 큰 피해는 컨트랙트에서 잘리므로 이벤트에 기록된 실제 반영량을 표시한다.
      const applied = effects[0]?.damage ?? 0;
      notify(
        ended
          ? '요격 성공 · 운석이 파괴되었습니다.'
          : `${currentItem.name} ${quantity}개 명중 · 피해 +${applied}`,
        'ok',
      );
    } catch (error) {
      if (unsentShot) {
        const shot = unsentShot;
        setUnsent((shots) => [...shots, shot]);
      }
      notify(errorMessage(error), 'error');
    } finally {
      setBusy('');
      actionLock.current = false;
    }
  };

  const select = useCallback((v: { lat: number; lon: number }) => {
    setSelected(v);
    setRotating(false);
  }, []);
  const focus = (lat: number, lon: number) => {
    select({ lat, lon });
    globe.current?.focus(lat, lon);
  };
  const deployContract = async () => {
    if (actionLock.current) return;
    actionLock.current = true;
    setBusy('배포 승인 대기');
    setHash('');
    try {
      const server = await economyRequest<{ signer: string }>('config');
      if (!isAddress(server.signer))
        throw new Error('발사 서버의 서명 주소를 먼저 설정해주세요.');
      const address = await deploy(server.signer, (h) => {
        setHash(h);
        setBusy('컨트랙트 배포 중');
      });
      setDraft((d) => ({ ...d, address }));
      notify(
        '배포가 완료되었습니다. 주소를 서버에도 설정해주세요.',
        'ok',
      );
    } catch (e) {
      notify(errorMessage(e), 'error');
    } finally {
      setBusy('');
      actionLock.current = false;
    }
  };
  const saveConfig = () => {
    if (!isAddress(draft.address)) {
      notify('올바른 컨트랙트 주소를 입력해주세요.', 'error');
      return;
    }
    if (draft.rpc) {
      try {
        const u = new URL(draft.rpc);
        if (!['https:', 'http:'].includes(u.protocol)) throw 0;
      } catch {
        notify('올바른 HTTP RPC URL을 입력해주세요.', 'error');
        return;
      }
    }
    localStorage.setItem(CONFIG_KEY, JSON.stringify(draft));
    setConfig({ ...draft });
    setLive(null);
    setModal(null);
  };
  const recent = (view?.history || [])
    .filter((r) => r.action === 'drop')
    .slice(0, 4);
  const filtered = (view?.history || []).filter((r) =>
    historyTab === 'mine'
      ? r.player.toLowerCase() === account.toLowerCase()
      : true,
  );
  return (
    <div className="app-shell">
      <header className="header">
        <a className="brand" href="/" aria-label="EARTHFALL 홈">
          <div className="brand-symbol">
            <Globe2 size={24} />
          </div>
          <span>
            EARTHFALL<small>METEOR DEFENSE SIMULATOR</small>
          </span>
        </a>
        <nav className="top-nav economy-nav" aria-label="주 메뉴">
          <button
            className={tab === 'main' ? 'nav-active' : ''}
            onClick={() => setTab('main')}
          >
            시뮬레이터
          </button>
          <button
            className={tab === 'mine' ? 'nav-active' : ''}
            onClick={() => {
              setReward(null);
              setTab('mine');
            }}
          >
            광산
          </button>
          <button
            className={tab === 'craft' ? 'nav-active' : ''}
            onClick={() => setTab('craft')}
          >
            제작
          </button>
          <button
            className={tab === 'market' ? 'nav-active' : ''}
            onClick={() => setTab('market')}
          >
            경매장
          </button>
          <button onClick={() => setModal('history')}>활동 기록</button>
          <button onClick={() => setModal('help')}>
            이용 안내 <ArrowUpRight size={13} />
          </button>
        </nav>
        <div className="header-actions">
          {isAdmin ? (
            <button
              className="network"
              onClick={() => {
                setDraft(config);
                setModal('settings');
              }}
            >
              <span className="network-dot" />
              SEPOLIA
              <ChevronDown size={14} />
            </button>
          ) : (
            <span className="network">
              <span className="network-dot" />
              SEPOLIA
            </span>
          )}
          <button className="wallet-button" onClick={connectWallet}>
            <Wallet size={16} />
            <span>{account ? short(account) : '지갑 연결'}</span>
          </button>
        </div>
      </header>
      <main>
        {tab === 'market' ? (
          <MarketPanel
            joined={contest?.joined}
            wallet={sepoliaConnected ? account : ''}
            token={authenticated ? authenticated.token : null}
            onAuthenticate={authenticate}
            authenticationBusy={!!busy}
          />
        ) : tab !== 'main' ? (
          <EconomyPanel
            tab={tab}
            state={economy}
            joined={contest?.joined}
            busy={!!busy}
            reward={reward?.mineral ?? ''}
            pending={
              authenticated ? (liveEconomy?.pending ?? 0) : 0
            }
            onMine={(mine, rock) => economyAction('mine', mine, rock)}
            onCraft={(id) => economyAction('craft', id)}
            onAuthenticate={authenticate}
          />
        ) : (
          <>
            {isAdmin && !config.address && (
              <div className="button-row">
                <button className="secondary-button" onClick={() => setModal('settings')}>
                  Sepolia 컨트랙트 설정
                </button>
              </div>
            )}
            <div className="season-bar">
              <div className="season-id">
                <span className="live-dot" />
                <span>
                  라운드{' '}
                  <strong>
                    {displaySeason ? String(displaySeason.id).padStart(3, '0') : '—'}
                  </strong>
                </span>
                <span className="pill">SHARED DEFENSE</span>
              </div>
              <div className="damage">
                <div className="damage-title">
                  <span>운석 파괴율</span>
                  <strong>
                    {damage.toFixed(1)}
                    <small>%</small>
                  </strong>
                </div>
                <div className="damage-track">
                  <span style={{ width: `${damage}%` }} />
                </div>
                <span className="damage-score">
                  {displaySeason?.damage.toLocaleString() || 0} /{' '}
                  {view?.limit.toLocaleString() || '—'} PT
                </span>
              </div>
              <div className="timer">
                <Clock size={17} />
                <div>
                  <span>{!view ? 'Sepolia 라운드' : waiting ? '첫 참가자 대기' : recruiting ? '휴식 종료까지' : '지구 충돌까지'}</span>
                  <strong>
                    {!view
                      ? !config.address
                        ? loadingServerConfig ? '서버 설정 확인 중' : '게임 준비 중'
                        : syncError ? 'Sepolia 연결 실패' : '라운드 조회 중'
                      : waiting ? '--:--:--' : remaining ? countdown : '전환 대기'}
                  </strong>
                </div>
              </div>
            </div>

            {contest && live && (
              <DefenseContest
                key={config.address + ':' + account}
                config={config}
                state={live}
                account={sepoliaConnected ? account : ''}
                token={authenticated?.token}
                now={now}
                refresh={async () => { setLive(await readChain(config, account)); }}
                onEconomy={setLiveEconomy}
                notify={notify}
              />
            )}
            {syncError && (
              <div className="sync-error">
                <Info size={16} />
                <span>{syncError}</span>
                {isAdmin && (
                  <button
                    onClick={() => {
                      setDraft(config);
                      setModal('settings');
                    }}
                  >
                    설정 확인
                  </button>
                )}
              </div>
            )}
            <div className="workspace">
              <aside className="arsenal panel">
                <div className="panel-title">
                  <Box size={16} />
                  <h2>미사일 선택</h2>
                  <span>{recipes.length}종</span>
                </div>
                <p className="panel-description">
                  이번 요격에 사용할 미사일을 선택하세요.
                </p>
                <div className="item-list">
                  {[
                    ...recipes.map(({ id }) => ITEMS[id]),
                  ].map((i) => (
                    <div
                      key={i.id}
                      className={`item-card ${item === i.id ? 'selected' : ''}`}
                      style={{ '--item-color': i.color } as React.CSSProperties}
                    >
                      <button
                        className="item-select"
                        onClick={() => setItem(i.id)}
                        aria-pressed={item === i.id}
                      >
                        <span className="item-icon">
                          <ItemIcon id={i.id} />
                        </span>
                        <span className="item-info">
                          <small>{i.code}</small>
                          <strong>{i.name}</strong>
                        </span>
                        <span className="radio-check">
                          {item === i.id && <Check size={10} />}
                        </span>
                      </button>
                      <div className="item-spec">
                        <span>
                          피해 <b>+{i.damage}</b>
                        </span>
                        <span>
                          보유 <b>{economy?.items[i.id] ?? '—'}</b>개
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
                <details>
                  <summary>광물 인벤토리</summary>
                  <Inventory state={economy} />
                </details>
                {!economy && (
                  <button
                    className="secondary-button"
                    disabled={!!busy}
                    onClick={authenticate}
                  >
                    지갑으로 인벤토리 열기
                  </button>
                )}
                {authenticated && !!liveEconomy?.pending && (
                  <p>발사 승인 대기 재고 {liveEconomy.pending}개</p>
                )}
                <div className="test-note">
                  <Info size={14} />
                  <p>
                    채굴과 제작에는 수수료가 없으며, Sepolia 요격에는 가스비가 발생합니다.
                  </p>
                </div>
              </aside>
              <section className={`planet-stage ${tracking ? 'tracking-stage' : ''} ${result === 'damage' ? 'asteroid-destroyed' : ''}`} aria-label="운석 방어 시뮬레이터">
                <div className="stage-top">
                  <span>
                    <Radio size={13} />{' '}
                    ONCHAIN SIMULATION
                  </span>
                </div>
                <div className="simulator-switch" role="group" aria-label="시뮬레이터 보기">
                  <button type="button" aria-pressed={!tracking} onClick={() => setSimulatorView('aim')}>
                    운석 조준
                  </button>
                  <button type="button" aria-pressed={tracking} onClick={() => setSimulatorView('approach')}>
                    접근 경로
                  </button>
                </div>
                <div className="stage-cross top-left" />
                <div className="stage-cross top-right" />
                <Globe
                  ref={globe}
                  selected={selected}
                  records={records}
                  onSelect={select}
                  rotating={rotating}
                  flash={flash}
                  approachScale={view ? 0.67 + 0.48 * (1 - Math.min(1, (recruiting ? duration : remaining * 1000) / duration)) : 0.67}
                />
                {contest && displaySeason && (
                  <ApproachView
                    tracking={tracking}
                    deadline={recruiting ? duration : deadline}
                    duration={duration}
                    endedAt={recruiting ? 0 : result === 'damage' ? displaySeason.endedAt : undefined}
                    result={result}
                  />
                )}
                <div className="planet-caption">
                  <strong>{result === 'damage' ? '운석 요격 성공' : result === 'time' ? '운석이 지구에 충돌했습니다' : recruiting ? '방어 참가 모집 중' : tracking ? countdown : '운석 표면을 클릭해 조준하세요'}</strong>
                  <span>{result ? '다음 운석에 대비하세요' : tracking ? '점선은 예상 이동 경로' : '드래그로 회전 · 스크롤로 확대'}</span>
                </div>
                {!tracking && <div className="globe-controls">
                  <button
                    className="icon-button"
                    aria-label="확대"
                    onClick={() => globe.current?.zoom(1)}
                  >
                    <Plus size={17} />
                  </button>
                  <button
                    className="icon-button"
                    aria-label="축소"
                    onClick={() => globe.current?.zoom(-1)}
                  >
                    <Minus size={17} />
                  </button>
                  <i />
                  <button
                    className={`icon-button ${rotating ? 'is-active' : ''}`}
                    aria-label={rotating ? '자동 회전 정지' : '자동 회전 시작'}
                    onClick={() => setRotating((x) => !x)}
                  >
                    {rotating ? <Pause size={15} /> : <Play size={15} />}
                  </button>
                  <button
                    className="icon-button"
                    aria-label="시점 초기화"
                    onClick={() => focus(23, 112)}
                  >
                    <RotateCcw size={15} />
                  </button>
                </div>}
                <div className="stage-bottom">
                  <span>
                    <span className="live-dot" />
                    {syncedAt
                        ? `최근 동기화 ${Math.max(0, Math.floor((now - syncedAt) / 1000))}초 전`
                        : '체인 상태 확인 중'}
                  </span>
                  <span>{roundRecords.length.toLocaleString()} IMPACTS</span>
                </div>
              </section>
              <aside className="target-panel panel">
                <div className="panel-title">
                  <Target size={16} />
                  <h2>요격 컨트롤</h2>
                </div>
                <div className="target-display">
                  <div className="target-reticle">
                    <Crosshair size={42} strokeWidth={1} />
                    <span />
                  </div>
                  <span className="eyebrow">TARGET COORDINATES</span>
                  <strong>요격 지점 선택</strong>
                  <div className="coordinate-readout">
                    <span>{coord(selected.lat, true)}</span>
                    <span>{coord(selected.lon, false)}</span>
                  </div>
                </div>
                <div className="loadout">
                  <span className="section-label">선택한 아이템</span>
                  <div>
                    <span
                      className="loadout-icon"
                      style={{ color: currentItem.color }}
                    >
                      <ItemIcon id={item} size={22} />
                    </span>
                    <span>
                      <strong>{currentItem.name}</strong>
                      <small>보유 {economy?.items[item] ?? 0}개</small>
                    </span>
                    <b>
                      +{currentDamage}
                      <small> PT</small>
                    </b>
                  </div>
                  <p>{currentItem.description}</p>
                </div>
                <button
                  className="launch-button"
                  disabled={
                    !!busy || !view || !contest ||
                    !contest.active || !!result || !contest.joined ||
                    (!economy?.items[item] && !retry) || !!syncError
                  }
                  onClick={() => {
                    setHash('');
                    setChosenQuantity(1);
                    setModal('drop');
                  }}
                >
                  <Crosshair size={17} />
                  {busy || '미사일 발사'}
                </button>
                <p className="launch-note">
                  {retry
                    ? '취소한 미사일을 다시 발사할 수 있습니다'
                    : !account
                      ? '발사 시 MetaMask 승인 필요'
                      : 'MetaMask 거래 승인 후 발사됩니다'}
                </p>
                <div className="season-rule">
                  <RotateCcw size={13} />
                  <span>충돌 전에 파괴율 100%를 달성하세요.</span>
                </div>
              </aside>
            </div>
            <section className="activity">
              <div className="activity-heading">
                <div>
                  <TowerControl size={16} />
                  <h2>최근 요격 기록</h2>
                  <span className="activity-label">
                    SHARED ACTIVITY
                  </span>
                </div>
                <button onClick={() => setModal('history')}>
                  전체 기록 <ChevronRight size={14} />
                </button>
              </div>
              <div className="activity-table">
                <div className="activity-row table-head">
                  <span>플레이어</span>
                  <span>아이템</span>
                  <span>요격 좌표</span>
                  <span>라운드</span>
                  <span>시간</span>
                  <span>기록</span>
                </div>
                {recent.length ? (
                  recent.map((r) => (
                    <div className="activity-row" key={r.id}>
                      <span className="player">
                        <span className="avatar">
                          {r.player.slice(2, 4)}
                        </span>
                        {short(r.player)}
                      </span>
                      <span
                        className="record-item"
                        style={{ color: ITEMS[r.item].color }}
                      >
                        <ItemIcon id={r.item} size={14} />
                        {ITEMS[r.item].name}{r.quantity > 1 && ` ×${r.quantity}`}
                      </span>
                      <span className="mono">
                        {coord(r.lat!, true)} / {coord(r.lon!, false)}
                      </span>
                      <span>#{String(r.season).padStart(3, '0')}</span>
                      <time>
                        {new Date(r.time).toLocaleTimeString('ko-KR', {
                          hour: '2-digit',
                          minute: '2-digit',
                          hour12: false,
                        })}
                      </time>
                      <span>
                        {r.hash ? (
                          <a
                            href={`https://sepolia.etherscan.io/tx/${r.hash}`}
                            target="_blank"
                            rel="noreferrer"
                            aria-label="거래 보기"
                          >
                            <ExternalLink size={14} />
                          </a>
                        ) : (
                          null
                        )}
                      </span>
                    </div>
                  ))
                ) : (
                  <div className="activity-empty">
                    <Radio size={19} />
                    <span>
                      아직 요격 기록이 없습니다. 첫 번째 미사일을 발사해보세요.
                    </span>
                  </div>
                )}
              </div>
            </section>
          </>
        )}
      </main>
      <footer>
        <span>
          EARTHFALL <i /> 운석 방어 시뮬레이션
        </span>
        <div>
          <span>
            Sepolia 테스트넷 · 테스트 ETH 사용
          </span>
          {isAdmin && (
            <button
              onClick={() => {
                setDraft(config);
                setModal('settings');
              }}
            >
              <Settings2 size={13} /> 설정
            </button>
          )}
        </div>
      </footer>
      {notice && (
        <div className={`toast ${notice.kind}`} role="status">
          {notice.kind === 'ok' ? <Check size={17} /> : <Info size={17} />}
          <span>{notice.text}</span>
          <button onClick={() => setNotice(null)} aria-label="알림 닫기">
            <X size={15} />
          </button>
        </div>
      )}
      {modal === 'drop' && (
        <Modal
          title="요격 내용을 확인하세요"
          sub="미사일 종류, 좌표 및 예상 피해를 확인해주세요."
          close={() => {
            if (!busy) setModal(null);
          }}
        >
          <div className="purchase-hero" style={{ color: currentItem.color }}>
            <ItemIcon id={item} size={40} />
            <span>
              {currentItem.code}
              <strong>{currentItem.name}</strong>
            </span>
          </div>
          <div className="review-line">
            <span>요격 좌표</span>
            <strong>
              {coord(selected.lat, true)} / {coord(selected.lon, false)}
            </strong>
          </div>
          <div className="review-line">
            <span>예상 피해 점수</span>
            <strong>+{expectedDamage} PT</strong>
          </div>
          <div className="review-line">
            <span>사용 수량</span>
            <div className="quantity-picker">
              <button
                className="icon-button"
                aria-label="수량 줄이기"
                disabled={!!busy || !!retry || quantity <= 1}
                onClick={() => setChosenQuantity(quantity - 1)}
              >
                <Minus size={15} />
              </button>
              <strong aria-live="polite">{quantity}개</strong>
              <button
                className="icon-button"
                aria-label="수량 늘리기"
                disabled={!!busy || !!retry || quantity >= maxQuantity}
                onClick={() => setChosenQuantity(quantity + 1)}
              >
                <Plus size={15} />
              </button>
              <button
                className="secondary-button"
                disabled={!!busy || !!retry || quantity >= maxQuantity}
                onClick={() => setChosenQuantity(maxQuantity)}
              >
                최대
              </button>
            </div>
          </div>
          <p className="modal-note">
            {retry
              ? '취소한 발사를 같은 수량으로 다시 보냅니다. '
              : `한 번에 최대 ${maxLaunchQuantity}개까지 같은 지점에 발사하며 가스비는 한 번만 냅니다. `}
            요격은 현재 라운드에서만 유효합니다. 시간이 끝나거나 운석이 먼저 파괴되면 발사가 거절됩니다.
            남은 내구도보다 큰 피해는 남은 내구도만큼만 점수에 반영됩니다.
          </p>
          <button
            className="launch-button"
            disabled={!!busy}
            onClick={transact}
          >
            {busy ? (
              <LoaderCircle size={16} className="spin" />
            ) : (
              <Crosshair size={16} />
            )}{' '}
            {busy || '요격 실행'}
          </button>
          <TxStatus hash={hash} />
        </Modal>
      )}
      {isAdmin && modal === 'settings' && (
        <Modal
          title="네트워크 설정"
          sub="MetaMask를 Sepolia에 연결해 플레이합니다."
          close={() => {
            if (!busy) setModal(null);
          }}
        >
          <div className="settings-section">
            <h3>Sepolia 공유 지구 연결</h3>
            <label className="field">
              컨트랙트 주소
              <input
                placeholder="0x…"
                value={draft.address}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, address: e.target.value.trim() }))
                }
              />
            </label>
            <label className="field">
              Sepolia RPC URL <span>선택 · 미입력 시 MetaMask 사용</span>
              <input
                type="url"
                placeholder="https://…"
                value={draft.rpc}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, rpc: e.target.value.trim() }))
                }
              />
            </label>
            <p className="modal-note">
              설정은 이 브라우저에 저장됩니다. API 서버에 컨트랙트 주소가 있으면
              새로고침할 때 서버 주소를 우선 사용합니다. 발사 승인은 서버 주소에만
              발급됩니다. RPC는 브라우저에서 접근하므로 비밀 키가 포함된 URL은
              사용하지 마세요.
            </p>
            <button
              className="launch-button"
              disabled={!!busy}
              onClick={saveConfig}
            >
              설정 저장하고 연결
            </button>
          </div>
          <div className="settings-section">
            <h3>V4 공유 운석 방어 컨트랙트 배포</h3>
            <p>
              발사 서버의 서명 주소를 연결한 V4를 배포합니다. 서버에서도 새
              컨트랙트 주소를 설정해야 합니다. MetaMask의 Sepolia 테스트 ETH와
              거래 승인이 필요합니다.
            </p>
            <button
              className="secondary-button"
              onClick={deployContract}
              disabled={!!busy}
            >
              {busy ? (
                <LoaderCircle size={15} className="spin" />
              ) : (
                <Globe2 size={15} />
              )}{' '}
              {busy || 'MetaMask로 배포'}
            </button>
            <TxStatus hash={hash} />
          </div>
        </Modal>
      )}
      {modal === 'history' && (
        <Modal
          title="활동 기록"
          sub={'현재와 직전 라운드 구간의 체인 기록입니다.'}
          close={() => setModal(null)}
        >
          <div className="tabs">
            <button
              className={historyTab === 'all' ? 'active' : ''}
              onClick={() => setHistoryTab('all')}
            >
              전체 활동
            </button>
            <button
              className={historyTab === 'mine' ? 'active' : ''}
              onClick={() => setHistoryTab('mine')}
            >
              내 활동
            </button>
            <button
              className={historyTab === 'seasons' ? 'active' : ''}
              onClick={() => setHistoryTab('seasons')}
            >
              지난 라운드
            </button>
          </div>
          <div className="history-list">
            {historyTab === 'seasons' ? (
              view?.seasons.length ? (
                view.seasons.map((s) => (
                  <div className="history-entry" key={s.id}>
                    <Globe2 size={22} />
                    <div>
                      <strong>라운드 #{s.id} 종료</strong>
                      <p>
                        {s.reason === 'time' ? '충돌' : '요격 성공'} ·
                        발사 {s.drops}회 · {s.damage} PT
                      </p>
                    </div>
                  </div>
                ))
              ) : (
                <p className="empty">아직 종료된 라운드가 없습니다.</p>
              )
            ) : filtered.length ? (
              filtered.map((r) => (
                <div className="history-entry" key={r.id}>
                  <span style={{ color: ITEMS[r.item].color }}>
                    <ItemIcon id={r.item} />
                  </span>
                  <div>
                    <strong>
                      {ITEMS[r.item].name} {r.quantity}개 발사
                      {r.damage !== undefined ? ` · +${r.damage} PT` : ''}
                    </strong>
                    <p>
                      {short(r.player)} ·{' '}
                      {new Date(r.time).toLocaleString('ko-KR')}
                      {` · 라운드 #${r.season}`}
                    </p>
                    <p>
                      {coord(r.lat!, true)} / {coord(r.lon!, false)}
                    </p>
                  </div>
                  {r.hash && (
                    <a
                      href={`https://sepolia.etherscan.io/tx/${r.hash}`}
                      target="_blank"
                      rel="noreferrer"
                      aria-label="거래 보기"
                    >
                      <ExternalLink size={15} />
                    </a>
                  )}
                </div>
              ))
            ) : (
              <p className="empty">표시할 활동이 없습니다.</p>
            )}
          </div>
        </Modal>
      )}
      {modal === 'help' && (
        <Modal title="운석 방어 방법" close={() => setModal(null)}>
          <div className="help-steps">
            <div>
              <span>1</span>
              <section>
                <h3>휴식 시간에 참가하세요</h3>
                <p>
                  라운드 사이 5분의 휴식 동안 0.001 Sepolia ETH를 내고 참가합니다. 참가한 지갑만 그 라운드에서 채굴하고 발사할 수 있습니다. 참가자가 없으면 첫 참가자를 기다렸다가 5분 뒤 시작합니다.
                </p>
              </section>
            </div>
            <div>
              <span>2</span>
              <section>
                <h3>미사일을 만들고 선택하세요</h3>
                <p>
                  광산에서 모은 광물로 미사일을 제작합니다. 재료를 모으기 어려운 미사일일수록 피해량이 큽니다. 발사 횟수 제한은 없으며, 가진 미사일만큼 발사할 수 있습니다. 라운드가 끝나면 남은 미사일과 광물은 모두 초기화됩니다.
                </p>
              </section>
            </div>
            <div>
              <span>3</span>
              <section>
                <h3>운석 표면을 조준하세요</h3>
                <p>운석을 드래그해 돌리고, 맞힐 지점을 클릭한 뒤 미사일을 발사하세요.</p>
              </section>
            </div>
            <div>
              <span>4</span>
              <section>
                <h3>충돌 전에 운석을 파괴하세요</h3>
                <p>
                  {`제한 시간은 ${duration / 3600000}시간입니다. 파괴율이 먼저 100%에 도달하면 방어에 성공합니다.`}
                </p>
              </section>
            </div>
            <div>
              <span>5</span>
              <section>
                <h3>상금을 수령하세요</h3>
                <p>
                  요격에 성공하면 피해 순위 1~3위가 상금의 50%, 30%, 20%를 받고, 동점자는 해당 순위의 몫을 나눕니다. 상금은 다음 라운드부터 시뮬레이터의 보상 받기 버튼에서 직접 수령합니다. 운석이 충돌하면 참가비는 다음 라운드 상금으로 이월됩니다.
                </p>
              </section>
            </div>
          </div>
          <p className="modal-note">
            같은 Sepolia 컨트랙트에 연결한 사용자와 라운드 상태를 공유합니다.
          </p>
        </Modal>
      )}
    </div>
  );
}
function TxStatus({ hash }: { hash: string }) {
  return hash ? (
    <p className="tx-status">
      <a
        href={`https://sepolia.etherscan.io/tx/${hash}`}
        target="_blank"
        rel="noreferrer"
      >
        거래 진행 확인 <ExternalLink size={12} />
      </a>
    </p>
  ) : null;
}
