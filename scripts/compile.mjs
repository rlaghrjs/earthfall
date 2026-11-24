import fs from 'node:fs';
import solc from 'solc';
// 브라우저와 CLI가 공용으로 사용하는 ABI와 배포 바이트코드를 생성한다.
const source = fs.readFileSync('contracts/Earthfall.sol', 'utf8');
const output = JSON.parse(
  solc.compile(
    JSON.stringify({
      language: 'Solidity',
      sources: { 'Earthfall.sol': { content: source } },
      settings: {
        optimizer: { enabled: true, runs: 200 },
        evmVersion: 'shanghai',
        outputSelection: { '*': { '*': ['abi', 'evm.bytecode'] } },
      },
    }),
  ),
);
const errors = (output.errors ?? []).filter((x) => x.severity === 'error');
if (errors.length)
  throw new Error(errors.map((x) => x.formattedMessage).join('\n'));
const c = output.contracts['Earthfall.sol'].Earthfall;
fs.mkdirSync('src/generated', { recursive: true });
fs.writeFileSync(
  'src/generated/Earthfall.json',
  JSON.stringify(
    { abi: c.abi, bytecode: '0x' + c.evm.bytecode.object },
    null,
    2,
  ),
);
console.log('Earthfall compiled:', c.evm.bytecode.object.length / 2, 'bytes');
