import { readFileSync } from 'node:fs';
import {
  ContractFactory,
  JsonRpcProvider,
  Wallet,
  isAddress,
  ZeroAddress,
} from 'ethers';

const {
  SEPOLIA_RPC_URL,
  DEPLOYER_PRIVATE_KEY,
  EARTHFALL_SIGNER_ADDRESS,
  EARTHFALL_MARKET_TREASURY,
} = process.env;
if (
  !SEPOLIA_RPC_URL ||
  !DEPLOYER_PRIVATE_KEY ||
  !isAddress(EARTHFALL_SIGNER_ADDRESS ?? '') ||
  EARTHFALL_SIGNER_ADDRESS === ZeroAddress ||
  !isAddress(EARTHFALL_MARKET_TREASURY ?? '') ||
  EARTHFALL_MARKET_TREASURY === ZeroAddress
) {
  throw new Error(
    'Set the Sepolia RPC, deployer key, listing signer address and market treasury.',
  );
}

const provider = new JsonRpcProvider(SEPOLIA_RPC_URL);
if ((await provider.getNetwork()).chainId !== 11155111n)
  throw new Error('Sepolia only');

const artifact = JSON.parse(
  readFileSync(
    new URL('../src/generated/EarthfallMarket.json', import.meta.url),
  ),
);
const market = await new ContractFactory(
  artifact.abi,
  artifact.bytecode,
  new Wallet(DEPLOYER_PRIVATE_KEY, provider),
).deploy(EARTHFALL_SIGNER_ADDRESS, EARTHFALL_MARKET_TREASURY);
await market.waitForDeployment();
console.log('EARTHFALL_MARKET=' + (await market.getAddress()));
