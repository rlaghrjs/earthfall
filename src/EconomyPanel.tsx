import { useState } from 'react';
import {
  rockCount,
  minerals,
  mines,
  recipes,
  type Economy,
} from './economy.mjs';

const fieldColumns = 4;
const fieldRows = 3;
const fieldSlots = Array.from({ length: fieldColumns * fieldRows }, (_, slot) => slot);
const rockStyles = ['beginner', 'surface', 'deep'];

function placeRock(occupied: number[]) {
  const available = fieldSlots.filter((slot) => !occupied.includes(slot));
  const slot = available[Math.floor(Math.random() * available.length)];
  return {
    slot,
    left: ((slot % fieldColumns + 0.44 + Math.random() * 0.12) / fieldColumns) * 100,
    top: ((Math.floor(slot / fieldColumns) + 0.35 + Math.random() * 0.3) / fieldRows) * 100,
  };
}

function createRockField() {
  const rocks: ReturnType<typeof placeRock>[] = [];
  for (let rock = 0; rock < rockCount; rock++) {
    rocks.push(placeRock(rocks.map(({ slot }) => slot)));
  }
  return rocks;
}

export function Inventory({ state }: { state: Economy | null }) {
  if (!state) return <p>지갑을 인증하면 보유량을 확인할 수 있습니다.</p>;
  return (
    <div className="inventory-grid">
      {Object.entries(minerals).map(([key, name]) => (
        <span key={key}>
          {name} <strong>{state.minerals[key]}</strong>
        </span>
      ))}
    </div>
  );
}

function MineralInventoryTable({
  state,
  caption,
  labelledBy,
}: {
  state: Economy | null;
  caption?: string;
  labelledBy?: string;
}) {
  if (!state) return <Inventory state={state} />;

  return (
    <table className="mineral-inventory-table" aria-labelledby={labelledBy}>
      {caption && <caption>{caption}</caption>}
      <thead>
        <tr>
          <th scope="col">광물</th>
          <th scope="col">보유 수량</th>
        </tr>
      </thead>
      <tbody>
        {Object.entries(minerals).map(([key, name]) => (
          <tr key={key}>
            <th scope="row">{name}</th>
            <td>{state.minerals[key]}개</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

type Props = {
  tab: 'mine' | 'craft';
  state: Economy | null;
  /** 현재 라운드 참가 여부. 라운드를 아직 조회하지 못했으면 undefined다. */
  joined: boolean | undefined;
  busy: boolean;
  pending: number;
  reward: string;
  onMine: (mine: number, rock: number) => Promise<string | null | undefined>;
  onCraft: (item: number) => void;
  onAuthenticate: () => void;
};

export default function EconomyPanel({
  tab,
  state,
  joined,
  busy,
  pending,
  reward,
  onMine,
  onCraft,
  onAuthenticate,
}: Props) {
  const [mine, setMine] = useState(0);
  const { clicks } = mines[mine];
  const [rockFields, setRockFields] = useState(() => mines.map(createRockField));
  const [rewardOrigin, setRewardOrigin] = useState<{
    mine: number;
    left: number;
    top: number;
    occurrence: number;
  } | null>(null);

  async function hitRock(rock: number, button: HTMLButtonElement) {
    const found = await onMine(mine, rock);
    if (found === null && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      button.querySelector('.mine-rock-shape')?.animate(
        [
          { translate: '0 0' },
          { translate: '-3px 2px' },
          { translate: '2px -1px' },
          { translate: '0 0' },
        ],
        { duration: 130, easing: 'ease-out' },
      );
    }
    if (!found) return;

    const { left, top } = rockFields[mine][rock];
    setRewardOrigin((previous) => ({
      mine,
      left,
      top,
      occurrence: (previous?.occurrence ?? 0) + 1,
    }));
    const replacement = placeRock(rockFields[mine].map(({ slot }) => slot));
    setRockFields((fields) =>
      fields.map((rocks, mineIndex) =>
        mineIndex === mine
          ? rocks.map((position, index) => (index === rock ? replacement : position))
          : rocks,
      ),
    );
  }
  return (
    <section className="panel economy-panel">
      <h1>{tab === 'mine' ? '광산' : '제작'}</h1>
      {!state && (
        <button
          className="secondary-button"
          disabled={busy}
          onClick={onAuthenticate}
        >
          지갑으로 인벤토리 열기
        </button>
      )}
      {tab === 'craft' && <p>미사일과 광물은 라운드가 끝나면 모두 초기화됩니다.</p>}
      {pending > 0 && <p>발사 승인으로 예약된 미사일 {pending}개</p>}
      {tab === 'mine' ? (
        <>
          <div className="button-row mine-switch" aria-label="광산 선택">
            {mines.map((entry, index) => (
              <button
                key={entry.name}
                className="secondary-button"
                aria-pressed={mine === index}
                onClick={() => setMine(index)}
              >
                {entry.name}
              </button>
            ))}
          </div>
          <p>
            {!state || joined
              ? `한 바위를 ${clicks}번 채굴하면 해당 광산의 확률에 따라 광물 1개를 얻습니다. 광물은 라운드가 끝나면 초기화됩니다.`
              : joined === undefined
                ? '라운드 참가 여부를 확인하고 있습니다.'
                : '이번 라운드에 참가한 지갑만 채굴할 수 있습니다. 시뮬레이터에서 참가해주세요.'}
          </p>
          <div className="mine-field-toolbar">
            <details name="mine-field-info">
              <summary className="secondary-button">인벤토리 보기</summary>
              <div className="mine-info-popup">
                <MineralInventoryTable state={state} caption="광물 인벤토리" />
              </div>
            </details>
            <details name="mine-field-info">
              <summary className="secondary-button">확률 보기</summary>
              <div className="mine-info-popup">
                <table>
                  <caption>{mines[mine].name}</caption>
                  <thead>
                    <tr>
                      <th scope="col">광물</th>
                      <th scope="col">획득 확률</th>
                    </tr>
                  </thead>
                  <tbody>
                    {Object.entries(mines[mine].odds).map(([key, chance]) => (
                      <tr key={key}>
                        <th scope="row">{minerals[key]}</th>
                        <td>{chance}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          </div>
          <div
            className="mine-rocks"
            data-rock-style={rockStyles[mine]}
            role="group"
            aria-label="채굴 필드"
          >
            {rockFields[mine].map(({ left, top }, rock) => {
              const hits = state?.rocks[mine][rock] ?? 0;
              return (
                <button
                  type="button"
                  key={rock}
                  className="mine-rock"
                  style={{ left: `${left}%`, top: `${top}%` }}
                  disabled={busy || !state || !joined}
                  aria-label={`바위 ${rock + 1}, ${hits} / ${clicks}`}
                  onClick={(event) => void hitRock(rock, event.currentTarget)}
                >
                  <span className="mine-rock-shape" aria-hidden="true">
                    {hits >= clicks * 0.3 && <span className="mine-rock-crack" />}
                    {hits >= clicks * 0.7 && <span className="mine-rock-crack mine-rock-crack-branch" />}
                  </span>
                  <span>{hits} / {clicks}</span>
                </button>
              );
            })}
            {reward && rewardOrigin?.mine === mine && (
              <span
                key={rewardOrigin.occurrence}
                className="mine-reward-popup"
                style={{
                  left: `clamp(min(76px, 30%), ${rewardOrigin.left}%, max(calc(100% - 76px), 70%))`,
                  top: `${rewardOrigin.top}%`,
                }}
                aria-hidden="true"
              >
                {minerals[reward]} 1개 획득
              </span>
            )}
          </div>
          <span className="mine-reward-status" role="status">
            {reward && <span key={rewardOrigin?.occurrence}>{minerals[reward]} 1개 획득</span>}
          </span>
        </>
      ) : (
        <div className="craft-layout">
          <section>
            <h2>제작식과 미사일 보유량</h2>
            <div className="recipe-grid">
              {recipes.map((recipe) => {
                const materials = Object.entries(recipe.materials);
                const craftable = state
                  ? Math.min(...materials.map(([key, count]) => Math.floor(state.minerals[key] / count)))
                  : null;
                return (
                  <article className="item-card recipe-card" key={recipe.id}>
                    <h3>{recipe.name}</h3>
                    <p>
                      피해 {recipe.damage} PT · 보유{' '}
                      {state?.items[recipe.id] ?? '—'}개
                    </p>
                    <ul>
                      {materials.map(([key, count]) => (
                        <li
                          key={key}
                          className={
                            state && state.minerals[key] < count
                              ? 'material-shortage'
                              : ''
                          }
                        >
                          {minerals[key]} {count}개
                        </li>
                      ))}
                    </ul>
                    <div className="recipe-actions">
                      <button
                        className="secondary-button"
                        disabled={busy || !craftable}
                        onClick={() => onCraft(recipe.id)}
                      >
                        1개 제작
                      </button>
                      {craftable !== null && <small>{craftable}개 제작 가능</small>}
                    </div>
                  </article>
                );
              })}
            </div>
          </section>
          <section className="craft-inventory">
            <h2 id="craft-inventory-title">광물 인벤토리</h2>
            <MineralInventoryTable state={state} labelledBy="craft-inventory-title" />
          </section>
        </div>
      )}
    </section>
  );
}
