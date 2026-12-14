const timeout = (promise, ms) => {
  let timer;
  const expired = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('RPC timeout')), ms);
  });
  return Promise.race([promise, expired]).finally(() => clearTimeout(timer));
};

/// 현재 라운드와 참가 여부를 관리한다. 재고는 라운드마다 초기화되므로 모든 재고 기록이 이 라운드 표식을 따른다.
/// 현재 라운드는 refreshMs마다 한 번만 읽고, 참가는 취소할 수 없으므로 확인된 지갑은 그 라운드 동안 기억한다.
export function createRounds({ contract, address, db, refreshMs = 5000, timeoutMs = 4000 }) {
  db.exec(
    'CREATE TABLE IF NOT EXISTS game_round (contract TEXT PRIMARY KEY, round INTEGER NOT NULL)',
  );
  const stored = db.prepare('SELECT round FROM game_round WHERE contract = ?').get(address);
  const store = db.prepare(
    'INSERT INTO game_round VALUES (?, ?) ON CONFLICT(contract) DO UPDATE SET round = excluded.round',
  );
  let round = stored ? BigInt(stored.round) : null;
  let checkedAt = -Infinity;
  let pending = null;
  let joined = new Set();

  // 늦게 동기화된 RPC가 지난 라운드를 돌려줘도 되돌아가지 않는다.
  function observe(current) {
    if (round !== null && current <= round) return;
    store.run(address, Number(current));
    round = current;
    joined = new Set();
  }

  async function refresh() {
    if (!contract) throw new Error('Game contract is not configured');
    if (Date.now() - checkedAt < refreshMs) return;
    pending ??= timeout(contract.currentSeason(), timeoutMs)
      .then(observe)
      .catch((error) => {
        // 일시적인 RPC 장애에는 마지막으로 확인한 라운드를 계속 사용한다.
        if (round === null) throw error;
      })
      .then(() => {
        checkedAt = Date.now();
      })
      .finally(() => {
        pending = null;
      });
    await pending;
  }

  return {
    refresh,
    observe,
    number: () => round,
    /// 재고, 발사 예약과 매물에 붙이는 표식이다. 컨트랙트를 새로 배포해도 달라진다. 아직 모르면 null이다.
    tag: () => (round === null ? null : address + ':' + round),
    /// beforeRead는 지갑별 조회가 필요할 때만 호출된다. 요청 횟수 제한에 쓴다.
    async hasEntered(wallet, beforeRead) {
      await refresh();
      const current = round;
      if (joined.has(wallet)) return true;
      beforeRead();
      const entered = await timeout(contract.joined(current, wallet), timeoutMs);
      if (entered && current === round) joined.add(wallet);
      return entered;
    },
  };
}
