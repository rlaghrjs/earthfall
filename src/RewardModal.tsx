import { useEffect, useState } from 'react';
import { formatEther } from 'ethers';
import { contestAction, errorMessage, readContestReward, type Config, type ContestReward } from './chain';
import { economyRequest, type EconomyReply } from './economy-api';
import Modal from './Modal';

type Props = {
  config: Config;
  account: string;
  token?: string;
  /** 현재 라운드 번호. 이보다 앞선 라운드의 보상만 받을 수 있다. */
  round: number;
  close: () => void;
  refresh: () => Promise<void>;
  onEconomy: (reply: EconomyReply) => void;
};

const results: Record<number, string> = {
  2: '취소 · 참가비 환불',
  3: '충돌 · 상금 이월',
  4: '요격 성공',
};

function prizeLabel(reward: ContestReward) {
  if (reward.amount) return formatEther(reward.amount) + ' Sepolia ETH';
  if (reward.claimed) return '수령 완료';
  if (!reward.joined) return '참가하지 않은 라운드';
  return '없음';
}

export default function RewardModal({ config, account, token, round, close, refresh, onEconomy }: Props) {
  const [input, setInput] = useState(String(round - 1));
  const [reward, setReward] = useState<ContestReward | null>(null);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const target = Number(input);
  const valid = Number.isSafeInteger(target) && target > 0 && target < round;

  useEffect(() => {
    setReward(null);
    if (!valid) return;
    let stopped = false;
    readContestReward(config, account, target).then(
      (next) => { if (!stopped) setReward(next); },
      (error) => { if (!stopped) setMessage(errorMessage(error)); },
    );
    return () => { stopped = true; };
  }, [config, account, target, valid, revision]);

  async function run(action: 'claim' | 'fragment') {
    if (busy) return;
    setBusy(true);
    setMessage(action === 'claim' ? '지갑에서 거래를 승인해주세요.' : '파편을 확인하고 있습니다.');
    try {
      if (action === 'claim') {
        await contestAction(config, account, 'claim', target);
        setMessage('수령했습니다.');
        setRevision((value) => value + 1);
        await refresh().catch(() => {});
      } else {
        const reply = await economyRequest<EconomyReply>('defense-fragment', { round: target, contract: config.address }, token);
        onEconomy(reply);
        setMessage(reply.reward ? '제작 재료인 적철석 파편 1개를 받았습니다.' : '이미 파편을 받았습니다.');
      }
    } catch (error) {
      setMessage(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  const fragment = !!reward && reward.phase === 4 && reward.score > 0;
  const pending = valid ? '확인 중' : '—';
  return (
    <Modal title="라운드 보상" sub="지난 라운드의 상금과 요격 파편을 받습니다." close={() => { if (!busy) close(); }}>
      <label className="field">
        라운드 번호
        <input
          type="number"
          min="1"
          max={round - 1}
          value={input}
          disabled={busy}
          onChange={(event) => { setInput(event.target.value); setMessage(''); }}
        />
      </label>
      <div className="review-line">
        <span>라운드 결과</span>
        <strong>{reward ? results[reward.phase] ?? '진행 중' : pending}</strong>
      </div>
      <div className="review-line">
        <span>받을 상금·환불</span>
        <strong>{reward ? prizeLabel(reward) : pending}</strong>
      </div>
      <div className="review-line">
        <span>요격 파편</span>
        <strong>{!reward ? pending : !fragment ? '없음' : token ? '적철석 1개' : '인벤토리 열기 필요'}</strong>
      </div>
      <div className="reward-actions">
        <button className="secondary-button" disabled={busy || !reward?.amount} onClick={() => void run('claim')}>
          상금·환불 수령
        </button>
        <button className="secondary-button" disabled={busy || !fragment || !token} onClick={() => void run('fragment')}>
          요격 파편 수령
        </button>
      </div>
      <p className="reward-message" role="status">
        {message || (valid ? '' : round > 2 ? `1부터 ${round - 1}까지 입력해주세요.` : '라운드 1만 조회할 수 있습니다.')}
      </p>
    </Modal>
  );
}
