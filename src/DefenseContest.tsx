import { useState } from 'react';
import { formatEther } from 'ethers';
import { contestAction, errorMessage, type Config } from './chain';
import type { EconomyReply } from './economy-api';
import RewardModal from './RewardModal';
import type { State } from './domain.mjs';

type Props = {
  config: Config;
  state: State;
  account: string;
  token?: string;
  now: number;
  refresh: () => Promise<void>;
  onEconomy: (reply: EconomyReply) => void;
  notify: (text: string, kind: 'ok' | 'error') => void;
};

const eth = (value: bigint) => formatEther(value) + ' Sepolia ETH';

export default function DefenseContest({ config, state, account, token, now, refresh, onEconomy, notify }: Props) {
  const contest = state.contest!;
  const round = state.season.id;
  const [rewardOpen, setRewardOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  // 휴식이 끝나도 참가자가 없으면 컨트랙트가 첫 참가자를 기다린다.
  const waiting = !contest.active && contest.entrants === 0 && now >= contest.recruitmentEnds;
  const phaseEnded = !waiting && now >= (contest.active
    ? state.season.startedAt + state.duration
    : contest.recruitmentEnds);
  const scores = new Map<string, number>();
  const scoreRound = contest.active ? round : round - 1;
  for (const hit of state.history) {
    if (hit.action !== 'drop' || hit.season !== scoreRound || !hit.damage) continue;
    const address = hit.player.toLowerCase();
    scores.set(address, (scores.get(address) ?? 0) + hit.damage);
  }
  const rankings = [...scores].sort((a, b) => b[1] - a[1]);
  const own = scores.get(account.toLowerCase()) ?? 0;
  const ownRank = own ? 1 + rankings.filter(([, score]) => score > own).length : null;
  const recruitmentSeconds = Math.max(0, Math.ceil((contest.recruitmentEnds - now) / 1000));

  async function join() {
    if (!account || busy) return;
    setBusy(true);
    try {
      await contestAction(config, account, 'join', round);
      notify('참가가 확정되었습니다.', 'ok');
      await refresh().catch(() => {});
    } catch (error) {
      notify(errorMessage(error), 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="defense-contest" aria-label="공유 방어전 상금과 순위">
      <div className="panel">
        <div className="contest-head">
          <h2>라운드 상금</h2>
          <button
            className="secondary-button"
            disabled={!account || round < 2}
            title={round < 2 ? '첫 라운드가 끝난 뒤 받을 수 있습니다' : undefined}
            onClick={() => setRewardOpen(true)}
          >
            보상 받기
          </button>
        </div>
        <strong>{eth(contest.carriedPrize + contest.fees)}</strong>
        <p>이월 {eth(contest.carriedPrize)} · 신규 {eth(contest.fees)}</p>
        <p>참가 {contest.entrants}명{contest.minimumEntrants > 0 && ` · 최소 ${contest.minimumEntrants}명`}</p>
        <div className="contest-status">
        {waiting && <p>첫 참가자를 기다리고 있습니다. 참가하면 5분 뒤 방어가 시작됩니다.</p>}
        {!contest.active && !waiting && !phaseEnded && <p>모집 마감까지 {Math.floor(recruitmentSeconds / 60)}분 {recruitmentSeconds % 60}초</p>}
        {!contest.active && !phaseEnded && !contest.joined && (
          <button className="secondary-button" disabled={!account || busy} onClick={() => void join()}>
            0.001 Sepolia ETH로 참가
          </button>
        )}
        {phaseEnded && <p role="status">Sepolia에서 라운드를 전환하는 중입니다.</p>}
        {contest.joined && <p>참가 완료 · 이번 라운드 발사 {contest.shots}회</p>}
        </div>
      </div>
      <div className="panel">
        <div className="contest-head">
          <h2>{contest.active ? '피해 순위' : '직전 라운드 피해 순위'}</h2>
        </div>
        {rankings.length ? (
          <ol>
            {rankings.slice(0, 3).map(([wallet, score]) => (
              <li key={wallet}>
                {1 + rankings.filter(([, value]) => value > score).length}위 · {wallet.slice(0, 6)}…{wallet.slice(-4)} · {score} PT
              </li>
            ))}
          </ol>
        ) : <p>아직 피해 기록이 없습니다.</p>}
        {ownRank && <p>내 순위 {ownRank}위 · {own} PT</p>}
      </div>
      {rewardOpen && (
        <RewardModal
          config={config}
          account={account}
          token={token}
          round={round}
          close={() => setRewardOpen(false)}
          refresh={refresh}
          onEconomy={onEconomy}
        />
      )}
    </section>
  );
}
