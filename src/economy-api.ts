import { BrowserProvider } from 'ethers';
import { walletProvider } from './chain';
import type { Economy } from './economy.mjs';

export type EconomyReply = {
  state: Economy;
  pending: number;
  reward?: string | null;
};
type ApprovalReply = EconomyReply & {
  approval: {
    item: number;
    quantity: number;
    latitude: number;
    longitude: number;
    season: number;
    deadline: number;
    id: string;
  };
  signature: string;
};

export async function economyRequest<T>(
  path: string,
  body?: object,
  token?: string,
): Promise<T> {
  const response = await fetch('/api/economy/' + path, {
    method: body ? 'POST' : 'GET',
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    },
    body: body && JSON.stringify(body),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data)
    throw Object.assign(
      new Error(data?.error ?? '인벤토리 서버에 연결할 수 없습니다.'),
      { status: response.status },
    );
  return data as T;
}

export async function authenticateEconomy(wallet: string) {
  const provider = new BrowserProvider(walletProvider());
  const signer = await provider.getSigner(wallet);
  const { message } = await economyRequest<{ message: string }>('challenge', {
    wallet,
  });
  const signature = await signer.signMessage(message);
  return (
    await economyRequest<{ token: string }>('login', {
      wallet,
      message,
      signature,
    })
  ).token;
}

export function requestApproval(
  token: string,
  contract: string,
  item: number,
  quantity: number,
  coordinates: { lat: number; lon: number },
  season: number,
  retry?: string,
) {
  return economyRequest<ApprovalReply>(
    'approval',
    {
      contract,
      item,
      quantity,
      latitude: Math.round(coordinates.lat * 10000),
      longitude: Math.round(coordinates.lon * 10000),
      season,
      retry,
    },
    token,
  );
}
