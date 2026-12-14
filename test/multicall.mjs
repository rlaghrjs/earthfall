import solc from 'solc';
import { multicallAddress } from '../server/market.mjs';

// 로컬 체인에는 공용 Multicall3가 없으므로 같은 함수를 가진 작은 컨트랙트를 같은 주소에 설치한다.
const source = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;
contract Multicall {
  struct Call { address target; bool allowFailure; bytes callData; }
  struct Result { bool success; bytes returnData; }
  function aggregate3(Call[] calldata calls) external payable returns (Result[] memory results) {
    results = new Result[](calls.length);
    for (uint256 i; i < calls.length; i++) {
      (results[i].success, results[i].returnData) = calls[i].target.call(calls[i].callData);
      require(results[i].success || calls[i].allowFailure);
    }
  }
}`;

export async function installMulticall(rpc) {
  const output = JSON.parse(
    solc.compile(
      JSON.stringify({
        language: 'Solidity',
        sources: { 'Multicall.sol': { content: source } },
        settings: {
          evmVersion: 'paris',
          outputSelection: { '*': { '*': ['evm.deployedBytecode.object'] } },
        },
      }),
    ),
  );
  const code =
    output.contracts['Multicall.sol'].Multicall.evm.deployedBytecode.object;
  await rpc.request({
    method: 'evm_setAccountCode',
    params: [multicallAddress, '0x' + code],
  });
  await rpc.request({ method: 'evm_mine', params: [] });
}
