import fs from 'node:fs';
import solc from 'solc';
// 브라우저와 CLI가 공용으로 사용하는 ABI와 배포 바이트코드를 생성한다.
for (const name of ['Earthfall', 'EarthfallV3', 'EarthfallMarket']) {
  const file = name + '.sol';
  const source = fs.readFileSync('contracts/' + file, 'utf8');
  const output = JSON.parse(
    solc.compile(
      JSON.stringify({
        language: 'Solidity',
        sources: { [file]: { content: source } },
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
  const c = output.contracts[file][name];
  fs.mkdirSync('src/generated', { recursive: true });
  fs.writeFileSync(
    'src/generated/' + name + '.json',
    JSON.stringify(
      { abi: c.abi, bytecode: '0x' + c.evm.bytecode.object },
      null,
      2,
    ),
  );
  console.log(name + ' compiled:', c.evm.bytecode.object.length / 2, 'bytes');
}
