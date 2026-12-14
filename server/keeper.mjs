import { Contract } from 'ethers';

const gwei = 1_000_000_000n;
// 다시 보낼 때마다 수수료가 오르므로 상한을 둔다.
const maxFee = 200n * gwei;
const raise = (previous, current) => {
  const next = (previous * 5n) / 4n + 1n;
  const fee = next > current ? next : current;
  return fee < maxFee ? fee : maxFee;
};

/// 시간이 지난 라운드를 전환한다. 거래가 제때 처리되지 않으면 같은 nonce에 더 높은 수수료로 다시 보낸다.
export function createKeeper({ contract, wallet, provider, chainId, timeoutMs = 120_000 }) {
  const writer = new Contract(contract.target, contract.interface, wallet);
  let advancing = false;
  let sent = null;

  async function overrides() {
    if (!sent) return {};
    // nonce가 이미 쓰였다면 이전 거래는 끝난 것이므로 새 거래로 보낸다.
    if ((await provider.getTransactionCount(wallet.address, 'latest')) > sent.nonce) {
      sent = null;
      return {};
    }
    const fee = await provider.getFeeData();
    if (sent.maxFeePerGas == null)
      return { nonce: sent.nonce, gasPrice: raise(sent.gasPrice, fee.gasPrice ?? 0n) };
    return {
      nonce: sent.nonce,
      maxFeePerGas: raise(sent.maxFeePerGas, fee.maxFeePerGas ?? 0n),
      maxPriorityFeePerGas: raise(sent.maxPriorityFeePerGas, fee.maxPriorityFeePerGas ?? 0n),
    };
  }

  return async function advanceRound() {
    if (advancing) return;
    advancing = true;
    try {
      if ((await provider.getNetwork()).chainId !== BigInt(chainId)) return;
      const [round, duration, rest, block] = await Promise.all([
        contract.currentSeason(), contract.seasonDuration(),
        contract.recruitmentDuration(), provider.getBlock('latest'),
      ]);
      if (!block || duration !== 43200n || rest !== 120n) return;
      const [contest, season] = await Promise.all([
        contract.contests(round), contract.seasons(round),
      ]);
      const now = BigInt(block.timestamp);
      const expired = contest.phase === 0n
        ? now >= contest.recruitmentEnds
        : contest.phase === 1n && now >= season.startedAt + duration;
      if (!expired) return;
      // 참가자가 없으면 컨트랙트가 첫 참가자를 기다린다. 이전에 배포한 컨트랙트는 바로 시작하므로 전환이 가능한지 먼저 확인한다.
      if (contest.phase === 0n && contest.entrants === 0n) {
        const ready = await contract.advance.staticCall(round).then(() => true, () => false);
        if (!ready) return;
      }
      const tx = await writer.advance(round, await overrides());
      sent = tx;
      await tx.wait(1, timeoutMs);
      sent = null;
    } catch (error) {
      console.error('Round transition failed:', error.code ?? error.name);
    } finally {
      advancing = false;
    }
  };
}
