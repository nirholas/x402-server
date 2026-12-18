// Read-only check of the EIP-712 domains this package advertises against the
// real token contracts. Skipped unless LIVE_RPC=1 (it makes public eth_calls).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPublicClient, http, parseAbi } from 'viem';
import { buildChallenge } from '../src/index.js';

const ABI = parseAbi(['function name() view returns (string)', 'function version() view returns (string)']);
const RPCS = {
	'eip155:8453': 'https://base-rpc.publicnode.com',
	'eip155:42161': 'https://arbitrum-one-rpc.publicnode.com',
	'eip155:84532': 'https://base-sepolia-rpc.publicnode.com',
};
const PAY_TO = '0x000000000000000000000000000000000000dEaD';

test('advertised USDC name/version match the deployed contracts', { skip: process.env.LIVE_RPC !== '1' && 'set LIVE_RPC=1' }, async () => {
	const c = buildChallenge({ price: '1', payTo: { base: PAY_TO, arbitrum: PAY_TO, 'base-sepolia': PAY_TO } });
	for (const a of c.accepts) {
		const client = createPublicClient({ transport: http(RPCS[a.network]) });
		assert.equal(await client.readContract({ address: a.asset, abi: ABI, functionName: 'name' }), a.extra.name, a.network);
		assert.equal(await client.readContract({ address: a.asset, abi: ABI, functionName: 'version' }), a.extra.version, a.network);
	}
});
