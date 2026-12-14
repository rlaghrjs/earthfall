import { useCallback, useEffect, useRef, useState } from 'react';
import type { RecordEntry } from './domain.mjs';

const spacing = 300;
const maxQueued = 10;

/**
 * 새로 확인된 발사를 시차를 두고 하나씩 내보내 폭발 이펙트를 재생한다.
 * history는 최신순이며, 조회 전이면 null이다. visible이 false면 이펙트를 쌓지 않고 버린다.
 */
export function useImpacts(history: RecordEntry[] | null, visible: boolean) {
  const [flash, setFlash] = useState<RecordEntry | null>(null);
  const seen = useRef(new Set<string>());
  const ready = useRef(false);
  const queue = useRef<RecordEntry[]>([]);
  const busy = useRef(false);

  const drain = useCallback(() => {
    if (busy.current) return;
    const next = queue.current.shift();
    if (!next) return;
    busy.current = true;
    setFlash(next);
  }, []);

  // 앞 이펙트가 화면에 전달된 뒤부터 간격을 센다. 화면이 느려도 이펙트가 서로 덮어써 사라지지 않는다.
  useEffect(() => {
    if (!flash) return;
    const timer = window.setTimeout(() => {
      busy.current = false;
      drain();
    }, spacing);
    return () => window.clearTimeout(timer);
  }, [flash, drain]);

  // 내 발사는 조회를 기다리지 않고 맨 앞에서 재생한다. 조회로 먼저 재생됐다면 반복하지 않는다.
  const play = useCallback(
    (record: RecordEntry) => {
      if (seen.current.has(record.id)) return;
      seen.current.add(record.id);
      queue.current.unshift(record);
      drain();
    },
    [drain],
  );

  useEffect(() => {
    if (!history) {
      ready.current = false;
      return;
    }
    const added = history.filter(({ id }) => !seen.current.has(id));
    for (const { id } of added) seen.current.add(id);
    // 처음 불러온 기록은 이미 지난 발사이므로 재생하지 않는다.
    const first = !ready.current;
    ready.current = true;
    if (
      first ||
      !visible ||
      document.hidden ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    )
      return;
    // 한꺼번에 많이 들어오면 최근 발사만 남기고 오래된 순서로 재생한다.
    queue.current = [...queue.current, ...added.reverse()].slice(-maxQueued);
    drain();
  }, [history, visible, drain]);

  // 다른 메뉴에 다녀왔을 때 지난 이펙트가 다시 재생되지 않게 한다.
  useEffect(() => {
    if (visible) return;
    queue.current = [];
    busy.current = false;
    setFlash(null);
  }, [visible]);

  return { flash, play };
}
