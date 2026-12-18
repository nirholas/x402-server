// Buyer-side helpers for tests: the official @x402 client, plus a manual
// EIP-3009 signer for payloads the official client refuses to build (expired,
// mis-addressed, wrong key). All signatures are real secp256k1 signatures over
// the token's EIP-712 domain taken from the requirement's `extra`.

import http from 'node:http';
import { x402Client } from '@x402/core/client';
import { ExactEvmScheme } from '@x402/evm/exact/client';
import { encodePaymentSignatureHeader, decodePaymentRequiredHeader, decodePaymentResponseHeader } from '@x402/core/http';
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts';

export { decodePaymentRequiredHeader, decodePaymentResponseHeader, encodePaymentSignatureHeader };

export function newAccount() {
	return privateKeyToAccount(generatePrivateKey());
}

const CHAIN_IDS = { 'eip155:8453': 8453, 'eip155:84532': 84532, 'eip155:42161': 42161 };

/** Build a v2 PaymentPayload with the official client (spend controls off: tests set prices). */
export async function officialPayload(paymentRequired, account) {
	const client = new x402Client();
	client.register('eip155:*', new ExactEvmScheme(account));
	client.setSpendControls(false);
	return client.createPaymentPayload(paymentRequired);
}

/** Sign an EIP-3009 authorization by hand. `overrides` change the signed message. */
export async function manualPayload(requirement, account, overrides = {}, resource) {
	const now = Math.floor(Date.now() / 1000);
	const authorization = {
		from: account.address,
		to: requirement.payTo,
		value: String(requirement.amount),
		validAfter: String(now - 600),
		validBefore: String(now + 60),
		nonce: `0x${Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex')}`,
		...overrides,
	};
	const signature = await account.signTypedData({
		domain: {
			name: requirement.extra.name,
			version: requirement.extra.version,
			chainId: CHAIN_IDS[requirement.network],
			verifyingContract: requirement.asset,
		},
		types: {
			TransferWithAuthorization: [
				{ name: 'from', type: 'address' },
				{ name: 'to', type: 'address' },
				{ name: 'value', type: 'uint256' },
				{ name: 'validAfter', type: 'uint256' },
				{ name: 'validBefore', type: 'uint256' },
				{ name: 'nonce', type: 'bytes32' },
			],
		},
		primaryType: 'TransferWithAuthorization',
		message: {
			from: authorization.from,
			to: authorization.to,
			value: BigInt(authorization.value),
			validAfter: BigInt(authorization.validAfter),
			validBefore: BigInt(authorization.validBefore),
			nonce: authorization.nonce,
		},
	});
	return { x402Version: 2, ...(resource ? { resource } : {}), accepted: requirement, payload: { authorization, signature } };
}

export function header(payload) {
	return encodePaymentSignatureHeader(payload);
}

/** Serve a (req, res) handler on an ephemeral port. */
export async function serve(handler) {
	const server = http.createServer((req, res) => {
		Promise.resolve(handler(req, res)).catch((err) => {
			res.statusCode = 599;
			res.end(String(err?.stack || err));
		});
	});
	await new Promise((r) => server.listen(0, '127.0.0.1', r));
	const base = `http://127.0.0.1:${server.address().port}`;
	return { base, close: () => new Promise((r) => server.close(r)) };
}

/** Fetch the 402, decode its PAYMENT-REQUIRED header. */
export async function challengeOf(url, init) {
	const res = await fetch(url, init);
	const h = res.headers.get('payment-required');
	return { res, status: res.status, body: await res.text(), paymentRequired: h ? decodePaymentRequiredHeader(h) : null };
}
