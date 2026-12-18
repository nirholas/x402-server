// Real-chain test against a local Base MAINNET fork. Skipped unless
// FORK_RPC_URL points at a running fork, e.g.
//
//   anvil --fork-url https://base-rpc.publicnode.com --port 8545 &
//   FORK_RPC_URL=http://127.0.0.1:8545 npm test
//
// Everything is mainnet: USDC 0x8335…2913 with its on-chain EIP-712 domain
// ("USD Coin"/"2"), chainId 8453. The payee and the facilitator gas key are
// fresh random keys, never anvil's default accounts (on a mainnet fork those
// carry EIP-7702 sweeper code).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPublicClient, createWalletClient, http, publicActions, keccak256, encodeAbiParameters, parseAbi, pad, toHex } from 'viem';
import { base } from 'viem/chains';
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts';
import { x402Facilitator } from '@x402/core/facilitator';
import { ExactEvmScheme } from '@x402/evm/exact/facilitator';
import { toFacilitatorEvmSigner } from '@x402/evm';
import { createX402Server, buildChallenge } from '../src/index.js';
import { officialPayload, header, serve, decodePaymentResponseHeader } from './helpers/buyer.js';

const RPC = process.env.FORK_RPC_URL;
const USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const ERC20 = parseAbi(['function balanceOf(address) view returns (uint256)', 'function name() view returns (string)', 'function version() view returns (string)']);

test('Base mainnet fork: official buyer → x402-server → official facilitator settles real USDC', { skip: !RPC && 'set FORK_RPC_URL to a Base mainnet fork' }, async () => {
	const transport = http(RPC);
	const pub = createPublicClient({ chain: base, transport });
	assert.equal(await pub.getChainId(), 8453, 'FORK_RPC_URL must be a Base mainnet fork');
	assert.equal(await pub.readContract({ address: USDC, abi: ERC20, functionName: 'name' }), 'USD Coin');
	assert.equal(await pub.readContract({ address: USDC, abi: ERC20, functionName: 'version' }), '2');

	const buyer = privateKeyToAccount(generatePrivateKey());
	const payee = privateKeyToAccount(generatePrivateKey()).address;
	const gas = privateKeyToAccount(generatePrivateKey());
	await pub.request({ method: 'anvil_setBalance', params: [gas.address, toHex(10n ** 18n)] });
	// FiatToken v2 keeps balances in mapping slot 9.
	const slot = keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [buyer.address, 9n]));
	await pub.request({ method: 'anvil_setStorageAt', params: [USDC, slot, pad(toHex(5_000_000n), { size: 32 })] });
	assert.equal(await pub.readContract({ address: USDC, abi: ERC20, functionName: 'balanceOf', args: [buyer.address] }), 5_000_000n);

	const wallet = createWalletClient({ account: gas, chain: base, transport }).extend(publicActions);
	const facilitator = new x402Facilitator();
	facilitator.register('eip155:8453', new ExactEvmScheme(toFacilitatorEvmSigner({ ...wallet, address: gas.address })));
	const seller = createX402Server({ facilitatorClient: facilitator });
	const route = seller.paid({ price: '10000', payTo: { base: payee } }, async (_q, res) => res.end('paid content'));
	const srv = await serve(route);
	try {
		const pr = buildChallenge({ price: '10000', payTo: { base: payee } });
		const r = await fetch(`${srv.base}/x`, { headers: { 'PAYMENT-SIGNATURE': header(await officialPayload(pr, buyer)) } });
		assert.equal(r.status, 200);
		assert.equal(await r.text(), 'paid content');
		const settle = decodePaymentResponseHeader(r.headers.get('payment-response'));
		const receipt = await pub.getTransactionReceipt({ hash: settle.transaction });
		assert.equal(receipt.status, 'success');
		assert.equal(await pub.readContract({ address: USDC, abi: ERC20, functionName: 'balanceOf', args: [payee] }), 10_000n);
	} finally {
		await srv.close();
	}
});
