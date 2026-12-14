/// 키마다 burst개까지 한 번에 허용하고, 이후에는 초당 perSecond개씩 다시 채운다.
export function createLimiter(burst, perSecond) {
  const buckets = new Map();
  const level = (bucket, time) =>
    Math.min(burst, bucket.tokens + ((time - bucket.time) / 1000) * perSecond);
  // 가득 찬 항목은 기록이 없는 것과 같으므로 지워서 메모리가 계속 늘지 않게 한다.
  setInterval(() => {
    const time = Date.now();
    for (const [key, bucket] of buckets)
      if (level(bucket, time) >= burst) buckets.delete(key);
  }, 60_000).unref();
  return (key = '') => {
    const time = Date.now();
    const bucket = buckets.get(key);
    const tokens = bucket ? level(bucket, time) : burst;
    const allowed = tokens >= 1;
    buckets.set(key, { tokens: allowed ? tokens - 1 : tokens, time });
    return allowed;
  };
}
