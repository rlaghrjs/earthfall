import {
  BrowserProvider,
  Contract,
  ContractFactory,
  JsonRpcProvider,
  isAddress,
  EventLog,
  type Eip1193Provider,
  type Provider,
} from 'ethers';
import artifact from './generated/Earthfall.json';
import {
  customSpec,
  createDemo,
  type State,
  type RecordEntry,
  type Season,
} from './domain.mjs';
export type WalletProvider = Eip1193Provider & {
  on?: (e: string, f: (...args: any[]) => void) => void;
  removeListener?: (e: string, f: (...args: any[]) => void) => void;
  isMetaMask?: boolean;
};
declare global {
  interface Window {
    ethereum?: WalletProvider;
  }
}
export type Config = { address: string; rpc: string };
export const SEPOLIA = 11155111n;
export function walletProvider() {
  if (!window.ethereum)
    throw new Error(
      'MetaMask 확장 프로그램이 필요합니다. 데스크톱 브라우저에서 연결해주세요.',
    );
  return window.ethereum;
}
export async function connect() {
  const p = new BrowserProvider(walletProvider());
  await p.send('eth_requestAccounts', []);
  return (await p.getSigner()).getAddress();
}
// 거래와 배포에 사용할 서명자를 만들기 전에 지갑이 Sepolia에 연결됐는지 확인한다.
export async function signer() {
  const raw = walletProvider();
  const chain = await raw.request({ method: 'eth_chainId' });
  if (chain !== '0xaa36a7')
    await raw.request({
      method: 'wallet_switchEthereumChain',
      params: [{ chainId: '0xaa36a7' }],
    });
  const p = new BrowserProvider(raw);
  if ((await p.getNetwork()).chainId !== SEPOLIA)
    throw new Error('Sepolia 네트워크로 전환해주세요.');
  return p.getSigner();
}
// 관람용 RPC가 설정되어 있으면 우선 사용한다. 조회에는 지갑 서명이 필요 없다.
export function readProvider(config: Config): Provider {
  if (config.rpc) return new JsonRpcProvider(config.rpc);
  if (window.ethereum) return new BrowserProvider(window.ethereum);
  throw new Error(
    '관람용 Sepolia RPC URL을 설정하거나 MetaMask를 연결해주세요.',
  );
}
export async function readChain(
  config: Config,
  account: string,
): Promise<State> {
  if (!isAddress(config.address))
    throw new Error('설정에서 배포된 컨트랙트 주소를 입력해주세요.');
  const p = readProvider(config);
  if ((await p.getNetwork()).chainId !== SEPOLIA)
    throw new Error('Sepolia 네트워크의 RPC 또는 지갑을 사용해주세요.');
  // 시즌, 잔액, 이벤트를 같은 시점의 데이터로 읽기 위해 조회 기준 블록을 고정한다.
  const block = await p.getBlockNumber();
  const c = new Contract(config.address, artifact.abi, p);
  const opts = { blockTag: block };
  const [id, duration, limit] = await Promise.all([
    c.currentSeason(opts),
    c.seasonDuration(opts),
    c.damageLimit(opts),
  ]);
  // version()이 없는 초기 컨트랙트와도 연결할 수 있도록 조회가 실패하면 V1으로 간주한다.
  const contractVersion = await c.version(opts).catch(() => 1n);
  const current = await c.seasons(id, opts);
  const toSeason = (sid: number, v: any): Season => ({
    id: sid,
    startedAt: Number(v.startedAt) * 1000,
    endedAt: Number(v.endedAt) * 1000,
    damage: Number(v.damage),
    drops: Number(v.drops),
    reason: Number(v.reason) === 1 ? 'time' : 'damage',
  });
  const state = createDemo();
  state.season = toSeason(Number(id), current);
  state.duration = Number(duration) * 1000;
  state.limit = Number(limit);
  state.customSupported = contractVersion >= 2n;
  state.inventory = [0, 0, 0];
  state.credit = '0';
  state.history = [];
  state.seasons = [];
  if (account)
    state.inventory = await Promise.all(
      [0, 1, 2].map(async (i) => Number(await c.balanceOf(account, i, opts))),
    );
  // 직전 시즌의 시작 블록부터 로그를 1,500블록씩 읽는다. 시간 만료 후 첫 투하까지의 대기 구간도 포함된다.
  let from = Number(current.startBlock);
  if (id > 1n) {
    const prev = await c.seasons(id - 1n, opts);
    state.seasons = [toSeason(Number(id) - 1, prev)];
    from = Number(prev.startBlock);
  }
  for (let start = from; start <= block; start += 1500) {
    const logs = await c.queryFilter('*', start, Math.min(start + 1499, block));
    for (const log of logs) {
      if (!(log instanceof EventLog)) continue;
      const a = log.args;
      if (log.eventName === 'ItemDropped')
        state.history.push({
          id: `${log.transactionHash}:${log.index}`,
          action: 'drop',
          player: a.player,
          season: Number(a.seasonId),
          item: Number(a.itemType),
          quantity: 1,
          lat: Number(a.latitude) / 10000,
          lon: Number(a.longitude) / 10000,
          time: Number(a.timestamp) * 1000,
          hash: log.transactionHash,
        });
      if (log.eventName === 'CustomMissileLaunched')
        state.history.push({
          id: `${log.transactionHash}:${log.index}`,
          action: 'drop',
          player: a.player,
          season: Number(a.seasonId),
          item: 3,
          power: Number(a.power),
          damage: Number(a.damage),
          paid: a.paid.toString(),
          quantity: 1,
          lat: Number(a.latitude) / 10000,
          lon: Number(a.longitude) / 10000,
          time: Number(a.timestamp) * 1000,
          hash: log.transactionHash,
        });
      if (log.eventName === 'ItemPurchased')
        state.history.push({
          id: `${log.transactionHash}:${log.index}`,
          action: 'buy',
          player: a.player,
          season: 0,
          item: Number(a.itemType),
          quantity: Number(a.quantity),
          time: Number(a.timestamp) * 1000,
          hash: log.transactionHash,
        });
    }
  }
  state.history = state.history
    .filter((r) => r.action === 'buy' || r.season >= Number(id) - 1)
    .reverse();
  return state;
}
export async function writeChain(
  config: Config,
  action: 'buy' | 'drop',
  item: number,
  quantity: number,
  coord: { lat: number; lon: number },
  season: number,
  onHash: (s: string) => void,
  power = 1,
) {
  const s = await signer();
  const c = new Contract(config.address, artifact.abi, s);
  // 위경도는 소수점 넷째 자리 정밀도의 정수로 전송한다. 구매 단가는 컨트랙트에서 읽는다.
  const tx =
    item === 3
      ? await c.launchCustom(
          Math.round(coord.lat * 10000),
          Math.round(coord.lon * 10000),
          season,
          { value: customSpec(power).cost },
        )
      : action === 'buy'
        ? await c.buyItem(item, quantity, {
            value: (await c.priceOf(item)) * BigInt(quantity),
          })
        : await c.dropItem(
            item,
            Math.round(coord.lat * 10000),
            Math.round(coord.lon * 10000),
            season,
          );
  onHash(tx.hash);
  const receipt = await tx.wait();
  if (!receipt || receipt.status !== 1) throw new Error('거래가 실패했습니다.');
  // 영수증에서 이번 거래의 투하 이벤트를 꺼내 화면의 일시 효과에 전달한다.
  const drops: RecordEntry[] = [];
  for (const log of receipt.logs) {
    try {
      const parsed = c.interface.parseLog(log);
      if (parsed?.name === 'ItemDropped') {
        const a = parsed.args;
        drops.push({
          id: `${tx.hash}:${log.index}`,
          action: 'drop',
          player: a.player,
          season: Number(a.seasonId),
          item: Number(a.itemType),
          quantity: 1,
          lat: Number(a.latitude) / 10000,
          lon: Number(a.longitude) / 10000,
          time: Number(a.timestamp) * 1000,
          hash: tx.hash,
        });
      } else if (parsed?.name === 'CustomMissileLaunched') {
        const a = parsed.args;
        drops.push({
          id: `${tx.hash}:${log.index}`,
          action: 'drop',
          player: a.player,
          season: Number(a.seasonId),
          item: 3,
          power: Number(a.power),
          damage: Number(a.damage),
          paid: a.paid.toString(),
          quantity: 1,
          lat: Number(a.latitude) / 10000,
          lon: Number(a.longitude) / 10000,
          time: Number(a.timestamp) * 1000,
          hash: tx.hash,
        });
      }
    } catch {}
  }
  return drops;
}
export async function deploy(onHash: (s: string) => void) {
  const s = await signer();
  const c = await new ContractFactory(
    artifact.abi,
    artifact.bytecode,
    s,
  ).deploy(86400, 10000);
  onHash(c.deploymentTransaction()!.hash);
  await c.waitForDeployment();
  return c.getAddress();
}
export function errorMessage(e: unknown) {
  const x = e as any;
  if (x?.code === 4001 || x?.code === 'ACTION_REJECTED')
    return '지갑에서 요청을 취소했습니다.';
  if (x?.code === 4902) return 'MetaMask에 Sepolia 네트워크를 추가해주세요.';
  if (x?.code === 'INSUFFICIENT_FUNDS')
    return '테스트 ETH가 부족합니다. 구매 금액 외에 가스비도 필요합니다.';
  const reason = x?.revert?.name;
  if (reason === 'SeasonChanged')
    return '다른 사용자가 시즌을 전환했습니다. 최신 상태를 확인한 뒤 다시 투하해주세요.';
  return x?.shortMessage || x?.message || '요청을 처리하지 못했습니다.';
}
