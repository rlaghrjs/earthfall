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
  History,
  ArrowUpRight,
  X,
  Flame,
  Snowflake,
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
  Download,
  Sparkles,
} from 'lucide-react';
import { formatEther, isAddress } from 'ethers';
import Globe, { type GlobeHandle } from './Globe';
import {
  ITEMS,
  createDemo,
  buy,
  drop,
  launchCustom,
  customSpec,
  type State,
  type RecordEntry,
} from './domain.mjs';
import {
  connect,
  readChain,
  writeChain,
  deploy,
  errorMessage,
  type Config,
} from './chain';
const DEMO_KEY = 'earthfall.demo.v1',
  CONFIG_KEY = 'earthfall.config.v1';
// 브라우저에 저장된 V1 데모 기록을 읽는다. 저장값이 없거나 형식을 확인할 수 없으면 초기 상태로 시작한다.
function loadDemo(): State {
  try {
    const x = JSON.parse(localStorage.getItem(DEMO_KEY) || 'null');
    if (
      x?.version === 1 &&
      Array.isArray(x.inventory) &&
      x.inventory.length === 3 &&
      Array.isArray(x.history) &&
      x.season &&
      Number.isFinite(x.season.startedAt)
    ) {
      BigInt(x.credit);
      return x;
    }
  } catch {}
  return createDemo();
}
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
  a === 'DEMO' ? '나 · DEMO' : `${a.slice(0, 6)}…${a.slice(-4)}`;
const money = (v: bigint | string) =>
  formatEther(v).replace(/0+$/, '').replace(/\.$/, '') || '0';
function ItemIcon({ id, size = 24 }: { id: number; size?: number }) {
  return id === 3 ? (
    <Sparkles size={size} />
  ) : id === 2 ? (
    <Snowflake size={size} />
  ) : id === 1 ? (
    <Flame size={size} />
  ) : (
    <Crosshair size={size} />
  );
}
function coord(v: number, lat: boolean) {
  return `${Math.abs(v).toFixed(4)}° ${lat ? (v >= 0 ? 'N' : 'S') : v >= 0 ? 'E' : 'W'}`;
}
function Modal({
  title,
  sub,
  children,
  close,
}: {
  title: string;
  sub?: string;
  children: React.ReactNode;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current;
    el?.showModal();
    return () => {
      el?.close();
    };
  }, []);
  return (
    <dialog
      ref={dialog}
      className="modal"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className="modal-head">
        <div>
          <div className="eyebrow">EARTHFALL CONTROL</div>
          <h2>{title}</h2>
          {sub && <p>{sub}</p>}
        </div>
        <button className="icon-button" aria-label="닫기" onClick={close}>
          <X size={20} />
        </button>
      </div>
      {children}
    </dialog>
  );
}
export default function App() {
  const [demo, setDemo] = useState<State>(loadDemo);
  const [mode, setMode] = useState<'demo' | 'live'>('demo');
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
    'settings' | 'history' | 'buy' | 'drop' | 'help' | null
  >(null);
  const [qty, setQty] = useState(1);
  const [power, setPower] = useState(5);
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
  const [flash, setFlash] = useState<RecordEntry | null>(null);
  const [syncedAt, setSyncedAt] = useState(0);

  const globe = useRef<GlobeHandle>(null);
  const actionLock = useRef(false);
  // 화면은 선택한 모드의 상태를 읽는다. 지구 표면에는 현재 시즌의 투하 기록만 전달한다.
  const view = mode === 'demo' ? demo : live;
  const currentItem = ITEMS[item];
  const custom = customSpec(power);
  const currentDamage = item === 3 ? custom.damage : currentItem.damage;
  const records = useMemo(
    () =>
      view?.history.filter(
        (r) => r.action === 'drop' && r.season === view.season.id,
      ) || [],
    [view],
  );
  const damage = view
    ? Math.min(100, (view.season.damage / view.limit) * 100)
    : 0;
  const remaining = view
    ? Math.max(
        0,
        Math.ceil((view.season.startedAt + view.duration - now) / 1000),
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
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 8000);
    return () => clearTimeout(t);
  }, [notice]);
  useEffect(() => {
    localStorage.setItem(DEMO_KEY, JSON.stringify(demo));
  }, []);
  useEffect(() => {
    const fn = (e: StorageEvent) => {
      if (e.key === DEMO_KEY) setDemo(loadDemo());
    };
    window.addEventListener('storage', fn);
    return () => window.removeEventListener('storage', fn);
  }, []);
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
  // 이전 조회가 진행 중이면 다음 주기를 건너뛴다. 설정이 바뀌면 기존 요청의 결과를 무시한다.
  useEffect(() => {
    if (mode !== 'live') return;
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
  }, [mode, config, account, network]);
  const connectWallet = async () => {
    try {
      setAccount(await connect());
      notify(
        '지갑을 연결했습니다. 구매와 투하는 선택한 모드에서 진행됩니다.',
        'ok',
      );
    } catch (e) {
      notify(errorMessage(e), 'error');
    }
  };
  // Web Locks를 지원하는 브라우저에서는 탭 사이의 읽기·수정·저장을 하나의 작업으로 처리한다.
  const mutateDemo = async (fn: (s: State) => State) => {
    const execute = () => {
      const next = fn(loadDemo());
      localStorage.setItem(DEMO_KEY, JSON.stringify(next));
      setDemo(next);
      return next;
    };
    return navigator.locks
      ? navigator.locks.request('earthfall-demo', execute)
      : execute();
  };
  // 잠금은 승인이나 저장이 끝나기 전에 같은 화면에서 요청이 중복 제출되는 것을 막는다.
  const transact = async (action: 'buy' | 'drop') => {
    if (actionLock.current || !view) return;
    actionLock.current = true;
    setHash('');
    setBusy(mode === 'demo' ? '처리 중' : '지갑 승인 대기');
    try {
      let effects: RecordEntry[] = [];
      let ended = false;
      if (mode === 'demo') {
        const next = await mutateDemo((s) =>
          action === 'buy'
            ? buy(s, item, qty)
            : item === 3
              ? launchCustom(
                  s,
                  power,
                  selected.lat,
                  selected.lon,
                  view.season.id,
                )
              : drop(s, item, selected.lat, selected.lon, view.season.id),
        );
        effects = action === 'drop' ? [next.history[0]] : [];
        ended = next.season.id !== view.season.id;
      } else {
        const connected = await connect();
        setAccount(connected);
        effects = await writeChain(
          config,
          action,
          item,
          qty,
          selected,
          view.season.id,
          (h) => {
            setHash(h);
            setBusy('블록 확인 대기');
          },
          power,
        );
        try {
          const next = await readChain(config, connected);
          ended = next.season.id !== view.season.id;
          setLive(next);
          setSyncedAt(Date.now());
          setSyncError('');
        } catch {
          setModal(null);
          setLive(null);
          setSyncError(
            '거래는 성공했습니다. 조회 연결을 복구하면 상태가 갱신됩니다. 중복 실행하지 마세요.',
          );
          notify('거래 성공. 화면 동기화를 기다리고 있습니다.', 'ok');
          return;
        }
      }
      // 시즌이 전환된 경우 새 지구에 이전 시즌의 투하 효과가 재생되지 않도록 한다.
      if (effects[0] && !ended) setFlash(effects[0]);
      else if (ended) setFlash(null);
      setModal(null);
      notify(
        ended
          ? '투하 완료. 종료 조건에 도달해 새 시즌이 시작되었습니다.'
          : action === 'buy'
            ? `${currentItem.name} ${qty}개를 구매했습니다.`
            : `${currentItem.name} 투하 완료 · 피해 +${currentDamage}`,
        'ok',
      );
    } catch (e) {
      notify(errorMessage(e), 'error');
      if (mode === 'live')
        readChain(config, account)
          .then(setLive)
          .catch(() => {});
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
  const openBuy = (id: number) => {
    setHash('');
    setItem(id);
    setQty(1);
    setModal('buy');
  };
  const deployContract = async () => {
    if (actionLock.current) return;
    actionLock.current = true;
    setBusy('배포 승인 대기');
    setHash('');
    try {
      const address = await deploy((h) => {
        setHash(h);
        setBusy('컨트랙트 배포 중');
      });
      setDraft((d) => ({ ...d, address }));
      notify(
        '배포가 완료되었습니다. 설정을 저장하면 Sepolia 모드로 연결됩니다.',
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
    setMode('live');
    setModal(null);
  };
  const recent = (view?.history || [])
    .filter((r) => r.action === 'drop')
    .slice(0, 4);
  const filtered = (view?.history || []).filter((r) =>
    historyTab === 'mine'
      ? r.player === (mode === 'demo' ? 'DEMO' : account)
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
            EARTHFALL<small>SHARED PLANET SIMULATOR</small>
          </span>
        </a>
        <nav className="top-nav" aria-label="주 메뉴">
          <button className="nav-active" onClick={() => setModal(null)}>
            시뮬레이터
          </button>
          <button onClick={() => setModal('history')}>활동 기록</button>
          <button onClick={() => setModal('help')}>
            이용 안내 <ArrowUpRight size={13} />
          </button>
        </nav>
        <div className="header-actions">
          <button
            className="network"
            onClick={() => {
              setDraft(config);
              setModal('settings');
            }}
          >
            <span className={`network-dot ${mode === 'demo' ? 'demo' : ''}`} />
            {mode === 'demo' ? 'DEMO' : 'SEPOLIA'}
            <ChevronDown size={14} />
          </button>
          <button className="wallet-button" onClick={connectWallet}>
            <Wallet size={16} />
            <span>{account ? short(account) : '지갑 연결'}</span>
          </button>
        </div>
      </header>
      <main>
        <section className="intro">
          <div>
            <div className="eyebrow">
              <span className="tiny-line" /> ONE PLANET. EVERY IMPACT.
            </div>
            <h1>
              하나의 지구, 함께 남기는 변화<span>.</span>
            </h1>
            <p>선명한 대륙, 움푹 파이는 지형. 나만의 충격을 남겨보세요.</p>
          </div>
          <div className="mode-switch" aria-label="실행 모드">
            <button
              className={mode === 'demo' ? 'active' : ''}
              onClick={() => {
                setMode('demo');
                setFlash(null);
              }}
            >
              데모 체험
            </button>
            <button
              className={mode === 'live' ? 'active' : ''}
              onClick={() => {
                if (!config.address) {
                  setDraft(config);
                  setModal('settings');
                } else {
                  setLive(null);
                  setMode('live');
                  setFlash(null);
                }
              }}
            >
              Sepolia 테스트넷 <ArrowUpRight size={12} />
            </button>
          </div>
        </section>
        <div className="season-bar">
          <div className="season-id">
            <span className="live-dot" />
            <span>
              시즌{' '}
              <strong>
                {view ? String(view.season.id).padStart(3, '0') : '—'}
              </strong>
            </span>
            <span className="pill">
              {mode === 'demo' ? 'DEMO WORLD' : 'SHARED WORLD'}
            </span>
          </div>
          <div className="damage">
            <div className="damage-title">
              <span>지구 피해량</span>
              <strong>
                {damage.toFixed(1)}
                <small>%</small>
              </strong>
            </div>
            <div className="damage-track">
              <span style={{ width: `${damage}%` }} />
            </div>
            <span className="damage-score">
              {view?.season.damage.toLocaleString() || 0} /{' '}
              {view?.limit.toLocaleString() || '—'} PT
            </span>
          </div>
          <div className="timer">
            <Clock size={17} />
            <div>
              <span>시즌 종료까지</span>
              <strong>
                {!view ? '연결 대기' : remaining ? countdown : '종료 대기'}
              </strong>
            </div>
          </div>
        </div>
        {mode === 'live' && view?.customSupported === false && (
          <div className="sync-error">
            <Info size={16} />
            <span>
              기존 V1 컨트랙트입니다. 커스텀 미사일은 V2 컨트랙트를 새로 배포한
              뒤 사용할 수 있습니다.
            </span>
            <button
              onClick={() => {
                setDraft(config);
                setModal('settings');
              }}
            >
              V2 배포
            </button>
          </div>
        )}
        {mode === 'live' && syncError && (
          <div className="sync-error">
            <Info size={16} />
            <span>{syncError}</span>
            <button
              onClick={() => {
                setDraft(config);
                setModal('settings');
              }}
            >
              설정 확인
            </button>
          </div>
        )}
        <div className="workspace">
          <aside className="arsenal panel">
            <div className="panel-title">
              <Box size={16} />
              <h2>미사일 선택</h2>
              <span>03 + CUSTOM</span>
            </div>
            <p className="panel-description">
              이번 투하에 사용할 아이템을 선택하세요.
            </p>
            <div className="item-list">
              {ITEMS.slice(0, 3).map((i) => (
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
                      보유 <b>{view?.inventory[i.id] ?? '—'}</b>개
                    </span>
                  </div>
                  <div className="item-buy">
                    <span>
                      {money(i.price)}
                      <small>
                        {' '}
                        {mode === 'demo' ? 'DEMO ETH' : 'TEST ETH'}
                      </small>
                    </span>
                    <button
                      disabled={!!busy || !view}
                      onClick={() => openBuy(i.id)}
                      aria-label={`${i.name} 구매`}
                    >
                      <Plus size={13} /> 구매
                    </button>
                  </div>
                </div>
              ))}
            </div>
            <button
              className={`custom-missile-card ${item === 3 ? 'selected' : ''}`}
              aria-pressed={item === 3}
              onClick={() => setItem(3)}
            >
              <span className="custom-badge">
                <Sparkles size={21} />
              </span>
              <span>
                <small>BUILD YOUR IMPACT</small>
                <strong>커스텀 미사일</strong>
                <em>금액으로 조절하는 파괴력</em>
              </span>
              <ChevronRight size={16} />
            </button>
            <div className="test-note">
              <Info size={14} />
              <p>
                {mode === 'demo'
                  ? '가상 아이템과 잔액으로 자유롭게 체험하세요. 데모 기록은 이 브라우저에 저장됩니다.'
                  : '실제 가치가 없는 Sepolia 테스트 ETH를 사용합니다. 가스비가 별도로 발생합니다.'}
              </p>
            </div>
            <button className="text-button" onClick={() => setModal('history')}>
              <History size={14} /> 내 활동 확인 <ChevronRight size={14} />
            </button>
          </aside>
          <section className="planet-stage" aria-label="공유 지구">
            <div className="stage-top">
              <span>
                <Radio size={13} />{' '}
                {mode === 'demo' ? 'LOCAL SIMULATION' : 'ONCHAIN SIMULATION'}
              </span>
              <span>CASUAL EARTH / V2</span>
            </div>
            <div className="surface-legend">
              <span>
                <i className="land-key" /> 대륙
              </span>
              <span>
                <i className="ocean-key" /> 바다
              </span>
              <span>
                <i className="crater-key" /> 크레이터
              </span>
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
            />
            <div className="planet-caption">
              <span className="eyebrow">OUR SHARED WORLD</span>
              <strong>지구를 클릭해 좌표를 선택하세요</strong>
              <span>드래그로 회전 · 스크롤로 확대 · 지형 변화 누적</span>
            </div>
            <div className="globe-controls">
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
            </div>
            <div className="stage-bottom">
              <span>
                <span className="live-dot" />
                {mode === 'demo'
                  ? '브라우저 데모'
                  : syncedAt
                    ? `최근 동기화 ${Math.max(0, Math.floor((now - syncedAt) / 1000))}초 전`
                    : '체인 상태 확인 중'}
              </span>
              <span>{records.length.toLocaleString()} IMPACTS</span>
            </div>
          </section>
          <aside className="target-panel panel">
            <div className="panel-title">
              <Target size={16} />
              <h2>투하 컨트롤</h2>
            </div>
            <div className="target-display">
              <div className="target-reticle">
                <Crosshair size={42} strokeWidth={1} />
                <span />
              </div>
              <span className="eyebrow">TARGET COORDINATES</span>
              <strong>투하 지점 선택</strong>
              <div className="coordinate-readout">
                <span>{coord(selected.lat, true)}</span>
                <span>{coord(selected.lon, false)}</span>
              </div>
            </div>
            <div className="coordinate-inputs">
              <label>
                위도
                <input
                  type="number"
                  min="-90"
                  max="90"
                  step="0.0001"
                  value={Number(selected.lat.toFixed(4))}
                  onChange={(e) => {
                    const v = e.target.valueAsNumber;
                    if (Number.isFinite(v) && v >= -90 && v <= 90)
                      focus(v, selected.lon);
                  }}
                />
              </label>
              <label>
                경도
                <input
                  type="number"
                  min="-180"
                  max="180"
                  step="0.0001"
                  value={Number(selected.lon.toFixed(4))}
                  onChange={(e) => {
                    const v = e.target.valueAsNumber;
                    if (Number.isFinite(v) && v >= -180 && v <= 180)
                      focus(selected.lat, v);
                  }}
                />
              </label>
            </div>
            <div className="city-picks">
              <button onClick={() => focus(37.5665, 126.978)}>서울</button>
              <button onClick={() => focus(40.7128, -74.006)}>뉴욕</button>
              <button onClick={() => focus(51.5074, -0.1278)}>런던</button>
              <button onClick={() => focus(-33.8688, 151.2093)}>시드니</button>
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
                  <small>
                    {item === 3
                      ? `${money(custom.cost)} ${mode === 'demo' ? 'DEMO' : 'TEST'} ETH`
                      : `보유 ${view?.inventory[item] ?? 0}개`}
                  </small>
                </span>
                <b>
                  +{currentDamage}
                  <small> PT</small>
                </b>
              </div>
              <p>{currentItem.description}</p>
            </div>
            {item === 3 && (
              <div className="custom-builder">
                <div className="builder-heading">
                  <span>투입 금액</span>
                  <strong>
                    {money(custom.cost)}{' '}
                    <small>{mode === 'demo' ? 'DEMO' : 'TEST'} ETH</small>
                  </strong>
                </div>
                <label className="power-label" htmlFor="custom-power">
                  출력 {power}단계 · 피해 +{custom.damage} PT
                </label>
                <input
                  id="custom-power"
                  aria-label="커스텀 미사일 출력"
                  type="range"
                  min="1"
                  max="50"
                  step="1"
                  value={power}
                  onChange={(e) => setPower(Number(e.target.value))}
                />
                <div className="power-limits">
                  <span>0.0001 ETH</span>
                  <span>0.005 ETH</span>
                </div>
                <div className="power-presets">
                  {[1, 5, 10, 25, 50].map((n) => (
                    <button
                      className={power === n ? 'active' : ''}
                      key={n}
                      onClick={() => setPower(n)}
                    >
                      {n}단계
                    </button>
                  ))}
                </div>
                <div className="impact-preview">
                  <span>
                    크레이터 반경 <b>×{(custom.radius / 0.075).toFixed(1)}</b>
                  </span>
                  <span>
                    깊이 <b>×{(custom.depth / 0.025).toFixed(1)}</b>
                  </span>
                </div>
                {mode === 'demo' && (
                  <p className="custom-balance">
                    사용 가능 <strong>{money(demo.credit)} DEMO ETH</strong>
                  </p>
                )}
                <p>
                  0.0001 ETH마다 피해 +10 PT. 발사 시 결제하며, 보유 아이템은
                  사용하지 않습니다.
                </p>
              </div>
            )}
            <button
              className="launch-button"
              disabled={
                !!busy ||
                !view ||
                (item === 3
                  ? mode === 'demo'
                    ? BigInt(view.credit) < custom.cost
                    : !view.customSupported
                  : !view.inventory[item]) ||
                (!!syncError && mode === 'live')
              }
              onClick={() => {
                setHash('');
                setModal('drop');
              }}
            >
              <Crosshair size={17} />
              {busy ? busy : item === 3 ? '커스텀 발사 준비' : '투하 준비'}
            </button>
            <p className="launch-note">
              {mode === 'demo'
                ? '데모 모드 · 지갑 승인 없이 체험'
                : !account
                  ? '투하 시 MetaMask 승인 필요'
                  : 'MetaMask 거래 승인 후 투하됩니다'}
            </p>
            <div className="season-rule">
              <RotateCcw size={13} />
              <span>
                시간 만료 또는 피해 100% 도달 시<br />
                새로운 지구가 시작됩니다.
              </span>
            </div>
          </aside>
        </div>
        <section className="activity">
          <div className="activity-heading">
            <div>
              <TowerControl size={16} />
              <h2>최근 투하</h2>
              <span className="activity-label">
                {mode === 'demo' ? 'DEMO ACTIVITY' : 'SHARED ACTIVITY'}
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
              <span>투하 좌표</span>
              <span>시즌</span>
              <span>시간</span>
              <span>기록</span>
            </div>
            {recent.length ? (
              recent.map((r) => (
                <div className="activity-row" key={r.id}>
                  <span className="player">
                    <span className="avatar">
                      {r.player === 'DEMO' ? 'D' : r.player.slice(2, 4)}
                    </span>
                    {short(r.player)}
                  </span>
                  <span
                    className="record-item"
                    style={{ color: ITEMS[r.item].color }}
                  >
                    <ItemIcon id={r.item} size={14} />
                    {ITEMS[r.item].name}
                    {r.item === 3 ? ` · ${r.power}단계` : ''}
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
                      <span className="demo-tag">DEMO</span>
                    )}
                  </span>
                </div>
              ))
            ) : (
              <div className="activity-empty">
                <Radio size={19} />
                <span>
                  아직 투하 기록이 없습니다. 첫 번째 흔적을 남겨보세요.
                </span>
              </div>
            )}
          </div>
        </section>
      </main>
      <footer>
        <span>
          EARTHFALL <i /> 하나의 지구를 공유하는 실험
        </span>
        <div>
          <span>
            {mode === 'demo'
              ? '데모 · 실제 거래 없음'
              : 'Sepolia 테스트넷 · 테스트 ETH 사용'}
          </span>
          <button
            onClick={() => {
              setDraft(config);
              setModal('settings');
            }}
          >
            <Settings2 size={13} /> 설정
          </button>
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
      {modal === 'buy' && (
        <Modal
          title={`${currentItem.name} 구매`}
          sub={
            mode === 'demo'
              ? '데모 잔액으로 구매합니다. 실제 거래는 발생하지 않습니다.'
              : 'Sepolia 테스트 ETH로 구매합니다. 네트워크 수수료가 추가됩니다.'
          }
          close={() => {
            if (!busy) setModal(null);
          }}
        >
          <div className="purchase-hero" style={{ color: currentItem.color }}>
            <ItemIcon id={item} size={45} />
            <span>
              {currentItem.code}
              <strong>{currentItem.name}</strong>
            </span>
          </div>
          <label className="field">
            구매 수량
            <input
              type="number"
              min="1"
              max="100"
              value={qty}
              onChange={(e) =>
                setQty(
                  Math.max(
                    1,
                    Math.min(100, Math.trunc(Number(e.target.value)) || 1),
                  ),
                )
              }
            />
          </label>
          <div className="review-line">
            <span>총 구매 금액</span>
            <strong>
              {money(currentItem.price * BigInt(qty))}{' '}
              {mode === 'demo' ? 'DEMO ETH' : 'TEST ETH'}
            </strong>
          </div>
          {mode === 'demo' && (
            <div className="review-line">
              <span>데모 잔액</span>
              <span>{money(demo.credit)} DEMO ETH</span>
            </div>
          )}
          <button
            className="launch-button"
            disabled={
              !!busy ||
              (mode === 'demo' &&
                BigInt(demo.credit) < currentItem.price * BigInt(qty))
            }
            onClick={() => transact('buy')}
          >
            {busy ? (
              <LoaderCircle size={16} className="spin" />
            ) : (
              <Wallet size={16} />
            )}{' '}
            {busy || '구매 확인'}
          </button>
          <TxStatus hash={hash} />
        </Modal>
      )}
      {modal === 'drop' && (
        <Modal
          title="투하 내용을 확인하세요"
          sub="미사일 종류와 지형 변화, 투입 금액을 확인해주세요."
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
            <span>투하 좌표</span>
            <strong>
              {coord(selected.lat, true)} / {coord(selected.lon, false)}
            </strong>
          </div>
          <div className="review-line">
            <span>피해 점수</span>
            <strong>+{currentDamage} PT</strong>
          </div>
          <div className="review-line">
            <span>{item === 3 ? '발사 비용' : '사용 수량'}</span>
            <strong>
              {item === 3
                ? `${money(custom.cost)} ${mode === 'demo' ? 'DEMO' : 'TEST'} ETH`
                : '1개'}
            </strong>
          </div>
          <p className="modal-note">
            시즌 #{view?.season.id}. 승인 중 시간이 만료되면 새 시즌에
            투하됩니다. 다른 사용자가 먼저 시즌을 전환하면 다시 확인해야 합니다.
          </p>
          <button
            className="launch-button"
            disabled={!!busy}
            onClick={() => transact('drop')}
          >
            {busy ? (
              <LoaderCircle size={16} className="spin" />
            ) : (
              <Crosshair size={16} />
            )}{' '}
            {busy || (item === 3 ? '결제하고 발사' : '투하 실행')}
          </button>
          <TxStatus hash={hash} />
        </Modal>
      )}
      {modal === 'settings' && (
        <Modal
          title="네트워크 설정"
          sub="체험용 데모와 실제 Sepolia 거래를 구분해서 사용합니다."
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
              설정은 이 브라우저에 저장됩니다. 공유하려는 사용자 모두 같은
              컨트랙트 주소를 사용해야 합니다. RPC는 브라우저에서 접근하므로
              비밀 키가 포함된 URL은 사용하지 마세요.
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
            <h3>V2 지구 컨트랙트 배포</h3>
            <p>
              커스텀 미사일을 지원하는 V2 컨트랙트를 24시간 / 피해 한도 10,000
              PT로 배포합니다. 기존 V1 주소에서는 기본 3종만 사용할 수 있습니다.
              MetaMask의 Sepolia 테스트 ETH와 거래 승인이 필요합니다.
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
          <div className="settings-section">
            <h3>데모 테스트 도구</h3>
            <p>이 브라우저의 가상 데이터만 변경됩니다.</p>
            <div className="button-row">
              <button
                className="secondary-button"
                disabled={!!busy}
                onClick={async () => {
                  await mutateDemo((s) => ({
                    ...s,
                    season: { ...s.season, startedAt: Date.now() - s.duration },
                  }));
                  setMode('demo');
                  notify(
                    '시간을 만료시켰습니다. 다음 투하에서 새 시즌이 시작됩니다.',
                  );
                  setModal(null);
                }}
              >
                시간 만료 테스트
              </button>
              <button
                className="secondary-button"
                disabled={!!busy}
                onClick={async () => {
                  await mutateDemo(() => createDemo());
                  setMode('demo');
                  setFlash(null);
                  notify('데모를 처음 상태로 되돌렸습니다.', 'ok');
                  setModal(null);
                }}
              >
                데모 초기화
              </button>
            </div>
          </div>
        </Modal>
      )}
      {modal === 'history' && (
        <Modal
          title="활동 기록"
          sub={
            mode === 'demo'
              ? '이 브라우저에 저장된 데모 활동입니다.'
              : '현재와 직전 시즌 구간의 체인 기록입니다. 전체 보관은 제공된 수집 서버로 확장할 수 있습니다.'
          }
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
              지난 시즌
            </button>
          </div>
          <div className="history-list">
            {historyTab === 'seasons' ? (
              view?.seasons.length ? (
                view.seasons.map((s) => (
                  <div className="history-entry" key={s.id}>
                    <Globe2 size={22} />
                    <div>
                      <strong>시즌 #{s.id} 종료</strong>
                      <p>
                        {s.reason === 'time' ? '시간 만료' : '피해 한도 도달'} ·
                        투하 {s.drops}회 · {s.damage} PT
                      </p>
                    </div>
                  </div>
                ))
              ) : (
                <p className="empty">아직 종료된 시즌이 없습니다.</p>
              )
            ) : filtered.length ? (
              filtered.map((r) => (
                <div className="history-entry" key={r.id}>
                  <span style={{ color: ITEMS[r.item].color }}>
                    <ItemIcon id={r.item} />
                  </span>
                  <div>
                    <strong>
                      {ITEMS[r.item].name}{' '}
                      {r.action === 'buy'
                        ? `${r.quantity}개 구매`
                        : r.item === 3
                          ? `${r.power}단계 발사`
                          : '투하'}
                    </strong>
                    <p>
                      {short(r.player)} ·{' '}
                      {new Date(r.time).toLocaleString('ko-KR')}
                      {r.action === 'drop' ? ` · 시즌 #${r.season}` : ''}
                    </p>
                    {r.action === 'drop' && (
                      <p>
                        {coord(r.lat!, true)} / {coord(r.lon!, false)}
                      </p>
                    )}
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
        <Modal title="지구에 첫 흔적을 남겨보세요" close={() => setModal(null)}>
          <div className="help-steps">
            <div>
              <span>1</span>
              <section>
                <h3>아이템을 선택하세요</h3>
                <p>
                  기본·대형·얼음 미사일은 서로 다른 크레이터와 효과를 남깁니다.
                  커스텀은 투입 금액을 조절해 발사합니다.
                </p>
              </section>
            </div>
            <div>
              <span>2</span>
              <section>
                <h3>지구에서 좌표를 고르세요</h3>
                <p>
                  지구를 클릭하거나 위도·경도를 입력하세요. 투하 준비 버튼에서
                  내용을 확인한 뒤 실행합니다.
                </p>
              </section>
            </div>
            <div>
              <span>3</span>
              <section>
                <h3>변화와 기록을 확인하세요</h3>
                <p>
                  파인 지형과 얼음은 시즌 동안 유지됩니다. 24시간 또는 피해
                  100%에 도달하면 새 지구가 시작되고 미사용 아이템은 유지됩니다.
                </p>
              </section>
            </div>
          </div>
          <p className="modal-note">
            데모는 이 브라우저의 가상 체험입니다. 공유 지구는 설정에서 같은
            Sepolia 컨트랙트에 연결한 사용자끼리 공유합니다. 실제 피해 계산과
            복구 기능은 포함하지 않습니다. 지형의 반경과 깊이는 게임용 시각
            수치입니다.
          </p>
          <a
            className="secondary-button download"
            href="/earthfall-source.zip"
            download
          >
            <Download size={16} /> 프로젝트 소스 다운로드
          </a>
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
