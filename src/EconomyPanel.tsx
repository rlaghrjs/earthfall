import { useState } from 'react';
import {
  clicksPerReward,
  rockCount,
  minerals,
  mines,
  recipes,
  type Economy,
} from './economy.mjs';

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

type Props = {
  tab: 'mine' | 'craft';
  state: Economy | null;
  busy: boolean;
  pending: number;
  reward: string;
  onMine: (mine: number, rock: number) => void;
  onCraft: (item: number) => void;
  onAuthenticate: () => void;
};

export default function EconomyPanel({
  tab,
  state,
  busy,
  pending,
  reward,
  onMine,
  onCraft,
  onAuthenticate,
}: Props) {
  const [mine, setMine] = useState(0);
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
            한 바위를 10번 채굴하면 해당 광산의 확률에 따라 광물 1개를 얻습니다.
          </p>
          <div className="inventory-grid">
            {Object.entries(mines[mine].odds).map(([key, chance]) => (
              <span key={key}>
                {minerals[key]} <strong>{chance}%</strong>
              </span>
            ))}
          </div>
          <div className="mine-rocks">
            {Array.from({ length: rockCount }, (_, rock) => (
              <button
                key={rock}
                className="mine-rock"
                disabled={busy || !state}
                onClick={() => onMine(mine, rock)}
              >
                <span className="mine-rock-shape" aria-hidden="true" />
                <strong>바위 {rock + 1}</strong>
                <span>
                  {state?.rocks[mine][rock] ?? 0} / {clicksPerReward}
                </span>
              </button>
            ))}
          </div>
          <p role="status">{reward ? `${minerals[reward]} 1개 획득` : ''}</p>
        </>
      ) : (
        <>
          <h2>광물 인벤토리</h2>
          <Inventory state={state} />
          <h2>제작식과 미사일 보유량</h2>
          <div className="recipe-grid">
            {recipes.map((recipe) => {
              const materials = Object.entries(recipe.materials);
              const enough =
                !!state &&
                materials.every(([key, count]) => state.minerals[key] >= count);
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
                        {minerals[key]} {count}개{' '}
                        {state && state.minerals[key] < count
                          ? `(${count - state.minerals[key]}개 부족)`
                          : ''}
                      </li>
                    ))}
                  </ul>
                  <button
                    className="secondary-button"
                    disabled={busy || !enough}
                    onClick={() => onCraft(recipe.id)}
                  >
                    1개 제작
                  </button>
                </article>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}
