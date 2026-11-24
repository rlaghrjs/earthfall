import fs from 'node:fs';
import { JsonRpcProvider, Wallet, ContractFactory } from 'ethers';
if (!process.env.SEPOLIA_RPC_URL || !process.env.DEPLOYER_PRIVATE_KEY)
  throw new Error(
    'Set SEPOLIA_RPC_URL and DEPLOYER_PRIVATE_KEY in your shell. Never commit keys. Or use the browser deployment button.',
  );
// 서명에 사용할 지갑을 만들기 전에 RPC의 네트워크를 확인한다.
const provider = new JsonRpcProvider(process.env.SEPOLIA_RPC_URL);
if ((await provider.getNetwork()).chainId !== 11155111n)
  throw new Error('Sepolia only');
const artifact = JSON.parse(fs.readFileSync('src/generated/Earthfall.json'));
const contract = await new ContractFactory(
  artifact.abi,
  artifact.bytecode,
  new Wallet(process.env.DEPLOYER_PRIVATE_KEY, provider),
).deploy(86400, 10000);
await contract.waitForDeployment();
console.log('Contract:', await contract.getAddress());
console.log(
  'Deployment block:',
  (await contract.deploymentTransaction().wait()).blockNumber,
);
