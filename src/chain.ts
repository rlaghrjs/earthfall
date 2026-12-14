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
import v4 from './generated/EarthfallV4.json';
import { ITEMS, type State, type RecordEntry, type Season } from './domain.mjs';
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
export const SEPOLIA_CHAIN_HEX = '0xaa36a7';
export function walletProvider() {
  if (!window.ethereum?.isMetaMask)
    throw new Error(
      'MetaMask 확장 프로그램이 필요합니다. 데스크톱 브라우저에서 연결해주세요.',
    );
  return window.ethereum;
}
export async function connect() {
  return (await signer()).getAddress();
}
// 거래와 배포에 사용할 서명자를 만들기 전에 지갑이 Sepolia에 연결됐는지 확인한다.
export async function signer() {
  const raw = walletProvider();
  const chain = await raw.request({ method: 'eth_chainId' });
  if (chain !== SEPOLIA_CHAIN_HEX)
    await raw.request({
      method: 'wallet_switchEthereumChain',
      params: [{ chainId: SEPOLIA_CHAIN_HEX }],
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
    '라운드를 보려면 MetaMask가 필요합니다. 데스크톱 브라우저에 설치한 뒤 새로고침해주세요.',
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
  // 라운드, 참가 상태, 이벤트를 같은 시점의 데이터로 읽기 위해 조회 기준 블록을 고정한다.
  const block = await p.getBlockNumber();
  const c = new Contract(config.address, v4.abi, p);
  const opts = { blockTag: block };
  // V4 공유 방어 컨트랙트만 지원한다. version()이 없거나 4가 아니면 연결하지 않는다.
  const contractVersion = await c.version(opts).catch(() => 0n);
  if (contractVersion !== 4n)
    throw new Error('V4 공유 방어 컨트랙트 주소를 연결해주세요.');
  const [id, duration, limit, minimumEntrants] = await Promise.all([
    c.currentSeason(opts),
    c.seasonDuration(opts),
    c.damageLimit(opts),
    c.minimumEntrants(opts),
  ]);
  const [current, round, joined, shots, previous] = await Promise.all([
    c.seasons(id, opts),
    c.contests(id, opts),
    account ? c.joined(id, account, opts) : false,
    account ? c.shots(id, account, opts) : 0n,
    id > 1n ? c.contests(id - 1n, opts) : null,
  ]);
  const toSeason = (sid: number, v: any): Season => ({
    id: sid,
    startedAt: Number(v.startedAt) * 1000,
    endedAt: Number(v.endedAt) * 1000,
    damage: Number(v.damage),
    drops: Number(v.drops),
    reason: Number(v.reason) === 1 ? 'time' : 'damage',
  });
  const state: State = {
    season: toSeason(Number(id), current),
    duration: Number(duration) * 1000,
    limit: Number(limit),
    contest: {
      minimumEntrants: Number(minimumEntrants),
      recruitmentEnds: Number(round.recruitmentEnds) * 1000,
      active: round.phase === 1n,
      entrants: Number(round.entrants),
      fees: round.fees,
      carriedPrize: round.carriedPrize,
      joined,
      shots: Number(shots),
      previousPhase: Number(previous?.phase ?? 0),
    },
    history: [],
    seasons: [],
  };
  // 직전 라운드와 이번 라운드의 방어 구간만 로그를 1,500블록씩 읽는다. 참가자를 기다린 구간에는 발사 기록이 없다.
  // 이전에 배포한 컨트랙트에는 activeBlock이 없으므로 라운드 시작 블록을 대신 쓴다.
  const activeBlock = async (round: bigint) =>
    Number(await c.activeBlock(round, opts).catch(() => 0n));
  const ranges: [number, number][] = [];
  if (id > 1n) {
    const prev = await c.seasons(id - 1n, opts);
    state.seasons = [toSeason(Number(id) - 1, prev)];
    ranges.push([
      (await activeBlock(id - 1n)) || Number(prev.startBlock),
      Number(current.startBlock),
    ]);
  }
  if (state.contest!.active)
    ranges.push([(await activeBlock(id)) || Number(current.startBlock) + 1, block]);
  const chunks = ranges.flatMap(([from, to]) => {
    const parts: [number, number][] = [];
    for (let start = from; start <= to; start += 1500)
      parts.push([start, Math.min(start + 1499, to)]);
    return parts;
  });
  for (const [start, end] of chunks) {
    const logs = await c.queryFilter('*', start, end);
    for (const log of logs) {
      if (!(log instanceof EventLog)) continue;
      const a = log.args;
      // 이전에 배포한 컨트랙트에는 지금 없는 미사일(관측형)의 기록이 남아 있을 수 있다.
      if (log.eventName === 'ItemDropped' && ITEMS[Number(a.itemType)])
        state.history.push({
          id: `${log.transactionHash}:${log.index}`,
          action: 'drop',
          player: a.player,
          season: Number(a.seasonId),
          item: Number(a.itemType),
          damage: Number(a.damage),
          quantity: Number(a.quantity),
          lat: Number(a.latitude) / 10000,
          lon: Number(a.longitude) / 10000,
          time: Number(a.timestamp) * 1000,
          hash: log.transactionHash,
        });
    }
  }
  state.history = state.history
    .filter((r) => r.season >= Number(id) - 1)
    .reverse();
  return state;
}

export async function writeChain(
  config: Config,
  account: string,
  approval: {
    item: number;
    quantity: number;
    latitude: number;
    longitude: number;
    season: number;
    deadline: number;
    id: string;
  },
  signature: string,
  onHash: (s: string) => void,
): Promise<RecordEntry[]> {
  const s = await signer();
  if ((await s.getAddress()).toLowerCase() !== account.toLowerCase())
    throw new Error('지갑 계정이 변경되었습니다.');
  // V4 ABI로 호출해야 참가·발사 횟수 오류를 이름으로 해석할 수 있다.
  const c = new Contract(config.address, v4.abi, s);
  const tx = await c.dropApproved(approval, signature);
  onHash(tx.hash);
  const receipt = await tx.wait();
  if (!receipt || receipt.status !== 1) throw new Error('거래가 실패했습니다.');
  return receipt.logs.flatMap((log: EventLog) => {
    if (log.address.toLowerCase() !== config.address.toLowerCase()) return [];
    const parsed = c.interface.parseLog(log);
    if (parsed?.name !== 'ItemDropped') return [];
    const a = parsed.args;
    return [
      {
        id: receipt.hash + ':' + log.index,
        action: 'drop' as const,
        player: a.player,
        season: Number(a.seasonId),
        item: Number(a.itemType),
        quantity: Number(a.quantity),
        damage: Number(a.damage),
        lat: Number(a.latitude) / 10000,
        lon: Number(a.longitude) / 10000,
        time: Number(a.timestamp) * 1000,
        hash: receipt.hash,
      },
    ];
  });
}
export async function deploy(
  launchSigner: string,
  onHash: (s: string) => void,
) {
  const s = await signer();
  // 진행시간, 내구도, x, 휴식시간, x
  const c = await new ContractFactory(v4.abi, v4.bytecode, s).deploy(
    43200,
    100,
    launchSigner,
    120,
    0,
  );
  onHash(c.deploymentTransaction()!.hash);
  await c.waitForDeployment();
  return c.getAddress();
}
export async function contestAction(
  config: Config,
  account: string,
  action: 'join' | 'claim',
  round: number,
) {
  const writer = await signer();
  if ((await writer.getAddress()).toLowerCase() !== account.toLowerCase())
    throw new Error('지갑 계정이 변경되었습니다.');
  const contract = new Contract(config.address, v4.abi, writer);
  const tx = action === 'join'
    ? await contract.join(round, { value: await contract.entryFee() })
    : await contract[action](round);
  const receipt = await tx.wait();
  if (!receipt || receipt.status !== 1) throw new Error('거래가 실패했습니다.');
}

export type ContestReward = {
  phase: number;
  amount: bigint;
  joined: boolean;
  claimed: boolean;
  score: number;
};
export async function readContestReward(
  config: Config,
  account: string,
  round: number,
): Promise<ContestReward> {
  const c = new Contract(config.address, v4.abi, readProvider(config));
  const [contest, amount, joined, claimed, score] = await Promise.all([
    c.contests(round),
    c.claimable(round, account),
    c.joined(round, account),
    c.claimed(round, account),
    c.scores(round, account),
  ]);
  return { phase: Number(contest.phase), amount, joined, claimed, score: Number(score) };
}
// V4 컨트랙트의 커스텀 오류를 화면 문구로 바꾼다. 가스 추정 단계와 블록 포함 후 실패에 함께 쓴다.
const revertMessages: Record<string, string> = {
  SeasonChanged: '라운드가 전환되었습니다. 최신 상태를 확인한 뒤 다시 시도해주세요.',
  EntryClosed: '참가 모집이 마감되었습니다. 다음 휴식 시간에 참가해주세요.',
  InvalidEntry: '이번 라운드에 참가한 지갑만 발사할 수 있습니다. 참가비와 중복 참가 여부를 확인해주세요.',
  RoundUnavailable: '지금은 방어가 진행 중이 아닙니다. 라운드 상태를 확인해주세요.',
  InvalidApproval: '발사 승인이 만료되었거나 이미 사용되었습니다. 다시 발사해주세요.',
  InvalidItem: '발사할 수 없는 미사일입니다.',
  InvalidQuantity: '한 번에 1개부터 10개까지 발사할 수 있습니다.',
  InvalidCoordinates: '좌표 범위를 확인해주세요.',
  NothingToClaim: '이 라운드에서 수령할 상금이나 환불이 없습니다.',
  TransferFailed: '수령 송금에 실패했습니다. 지갑 주소를 확인해주세요.',
};
export function errorMessage(e: unknown) {
  const x = e as any;
  if (x?.code === 4001 || x?.code === 'ACTION_REJECTED')
    return '지갑에서 요청을 취소했습니다.';
  if (x?.code === 4902) return 'MetaMask에 Sepolia 네트워크를 추가해주세요.';
  if (x?.code === 'INSUFFICIENT_FUNDS')
    return '테스트 ETH가 부족합니다. 발사와 참가에는 가스비가 필요합니다.';
  const reason = x?.revert?.name;
  if (reason && reason in revertMessages) return revertMessages[reason];
  return x?.shortMessage || x?.message || '요청을 처리하지 못했습니다.';
}
