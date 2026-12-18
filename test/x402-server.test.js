// x402-server tests. Every attack in docs/x402-correctness.md §6 (nirholas/agenti)
// has a test here, named with its id (A1–A14). The facilitator is the official
// @x402/evm `exact` facilitator over a simulated Base-mainnet USDC (see
// helpers/sim-facilitator.js); buyer signatures are real secp256k1 signatures
// over the mainnet EIP-712 domain ("USD Coin"/"2", chainId 8453).

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
	createX402Server,
	buildChallenge,
	feeSplit,
	fetchAdapter,
	createPqJwsSigner,
	generateReceiptKeys,
	verifyPqJws,
	didDocument,
	ALG_ML_DSA_65,
	ALG_HYBRID,
	NETWORK_BASE_MAINNET,
	NETWORK_BASE_SEPOLIA,
	NETWORK_SOLANA_MAINNET,
	MAX_PAYMENT_HEADER_BYTES,
} from '../src/index.js';
import { createSimFacilitator, serveFacilitator, BASE_USDC } from './helpers/sim-facilitator.js';
import {
	newAccount, officialPayload, manualPayload, header, serve, challengeOf,
	decodePaymentResponseHeader,
} from './helpers/buyer.js';

const PAY_TO = newAccount().address;
const SOL_PAY_TO = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin';
const SOL_FEE_PAYER = '2wKupLR9q6wXYppw8Gr2NvWxKBUqm4PPJKkQfoxHDBg4';
const SOL_TREASURY = 'GThUX1Atko4tqhN2NaiTazWSeFWMuiUvfFnyJyUghFMJ';
const ATTACKER = '0x000000000000000000000000000000000000bad1';

function setup({ hooks, receipts, routeOpts = {}, handler, adapter } = {}) {
	const sim = createSimFacilitator({ hooks });
	const seller = createX402Server({ facilitatorClient: sim.client, receipts });
	let runs = 0;
	const h = handler ?? (async (_req, res, payment) => {
		runs++;
		res.setHeader('content-type', 'application/json');
		res.end(JSON.stringify({ secret: 'the paid content', payer: payment.payer }));
	});
	const route = seller.paid({ price: '10000', payTo: { base: PAY_TO }, ...routeOpts, ...(adapter ? { adapter } : {}) }, async (...a) => { return h(...a); });
	return { sim, seller, route, runs: () => runs, countRun: () => runs++ };
}

async function funded(sim, amount = 1_000_000n) {
	const buyer = newAccount();
	sim.usdc.mint(buyer.address, amount);
	return buyer;
}

describe('challenge (A1)', () => {
	test('buildChallenge emits a v2 PaymentRequired with CAIP-2 networks and per-chain EIP-712 domains', () => {
		const c = buildChallenge({
			price: '50000',
			payTo: { solana: SOL_PAY_TO, base: PAY_TO, arbitrum: PAY_TO, 'base-sepolia': PAY_TO },
			feePayer: SOL_FEE_PAYER,
			resourceUrl: 'https://api.example.com/thing',
			description: 'Doc summarize',
		});
		assert.equal(c.x402Version, 2);
		assert.deepEqual(c.resource, { url: 'https://api.example.com/thing', mimeType: 'application/json', description: 'Doc summarize' });
		assert.equal(c.fee, undefined, 'no non-standard fee field on the wire');
		const byNet = Object.fromEntries(c.accepts.map((a) => [a.network, a]));
		assert.deepEqual(byNet[NETWORK_BASE_MAINNET], {
			scheme: 'exact', network: 'eip155:8453', amount: '50000',
			asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', payTo: PAY_TO, maxTimeoutSeconds: 60,
			extra: { name: 'USD Coin', version: '2' },
		});
		assert.deepEqual(byNet['eip155:42161'].extra, { name: 'USD Coin', version: '2' });
		assert.equal(byNet['eip155:42161'].asset, '0xaf88d065e77c8cC2239327C5EDb3A432268e5831');
		assert.deepEqual(byNet[NETWORK_BASE_SEPOLIA].extra, { name: 'USDC', version: '2' }, 'Base Sepolia USDC is "USDC", not "USD Coin"');
		assert.equal(byNet[NETWORK_BASE_SEPOLIA].asset, '0x036CbD53842c5426634e7929541eC2318f3dCF7e');
		assert.deepEqual(byNet[NETWORK_SOLANA_MAINNET], {
			scheme: 'exact', network: NETWORK_SOLANA_MAINNET, amount: '50000',
			asset: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', payTo: SOL_PAY_TO, maxTimeoutSeconds: 60,
			extra: { feePayer: SOL_FEE_PAYER },
		});
		for (const a of c.accepts) assert.equal(a.resource, undefined, 'no v1 resource field inside an accept');
	});

	test('the EVM accepts match what the official @x402/evm server would advertise', async () => {
		const { ExactEvmScheme } = await import('@x402/evm/exact/server');
		const s = new ExactEvmScheme();
		for (const [lane, net] of [['base', 'eip155:8453'], ['base-sepolia', 'eip155:84532']]) {
			const ours = buildChallenge({ price: '10000', payTo: { [lane]: PAY_TO } }).accepts[0];
			const sdk = await s.parsePrice('$0.01', net);
			assert.equal(ours.asset.toLowerCase(), sdk.asset.toLowerCase(), lane);
			assert.equal(ours.amount, sdk.amount, lane);
			assert.equal(ours.extra.name, sdk.extra.name, lane);
			assert.equal(ours.extra.version, sdk.extra.version, lane);
		}
	});

	test('rejects bad config: zero/decimal price, custom EVM asset without its domain, $THREE off Solana, missing fee payer', () => {
		assert.throws(() => buildChallenge({ price: '0', payTo: { base: PAY_TO } }), /positive whole/);
		assert.throws(() => buildChallenge({ price: '1.5', payTo: { base: PAY_TO } }), /positive whole/);
		assert.throws(() => buildChallenge({ price: '1', payTo: { base: PAY_TO }, asset: { base: '0x1111111111111111111111111111111111111111' } }), /EIP-712 domain/);
		assert.throws(() => buildChallenge({ price: '1', payTo: { base: PAY_TO }, asset: 'three' }), /Solana-only/);
		const saved = process.env.X402_FEE_PAYER_SOLANA;
		delete process.env.X402_FEE_PAYER_SOLANA;
		try {
			assert.throws(() => buildChallenge({ price: '1', payTo: { solana: SOL_PAY_TO } }), (e) => e.code === 'missing_fee_payer');
		} finally {
			if (saved !== undefined) process.env.X402_FEE_PAYER_SOLANA = saved;
		}
	});

	test('A1: no PAYMENT-SIGNATURE → 402 with a valid base64 PAYMENT-REQUIRED and CORS exposure', async () => {
		const { route, runs } = setup();
		const srv = await serve(route);
		try {
			const { res, status, paymentRequired } = await challengeOf(`${srv.base}/paid`);
			assert.equal(status, 402);
			assert.equal(paymentRequired.x402Version, 2);
			assert.equal(paymentRequired.accepts[0].amount, '10000');
			assert.match(res.headers.get('access-control-expose-headers'), /PAYMENT-REQUIRED/);
			assert.match(res.headers.get('access-control-expose-headers'), /PAYMENT-RESPONSE/);
			assert.equal(runs(), 0);
		} finally {
			await srv.close();
		}
	});
});

describe('happy path', () => {
	test('official buyer client pays on Base with the mainnet domain; content only after settlement', async () => {
		const { sim, route, runs } = setup();
		const buyer = await funded(sim);
		const srv = await serve(route);
		try {
			const { paymentRequired } = await challengeOf(`${srv.base}/paid`);
			const payload = await officialPayload(paymentRequired, buyer);
			assert.equal(payload.x402Version, 2);
			const res = await fetch(`${srv.base}/paid`, { headers: { 'PAYMENT-SIGNATURE': header(payload) } });
			assert.equal(res.status, 200);
			const body = await res.json();
			assert.equal(body.secret, 'the paid content');
			assert.equal(body.payer, buyer.address);
			const receipt = decodePaymentResponseHeader(res.headers.get('payment-response'));
			assert.equal(receipt.success, true);
			assert.match(receipt.transaction, /^0x[0-9a-f]{64}$/);
			assert.equal(receipt.network, 'eip155:8453');
			assert.equal(sim.usdc.balanceOf(PAY_TO), 10000n, 'payTo received the full price on the simulated chain');
			assert.equal(sim.usdc.balanceOf(buyer.address), 990000n);
			assert.equal(runs(), 1);
		} finally {
			await srv.close();
		}
	});

	test('a signature over the testnet domain name ("USDC") fails against mainnet USDC', async () => {
		const { sim, seller } = setup();
		const buyer = await funded(sim);
		const req = buildChallenge({ price: '10000', payTo: { base: PAY_TO } }).accepts[0];
		const wrongDomain = await manualPayload({ ...req, extra: { name: 'USDC', version: '2' } }, buyer);
		wrongDomain.accepted = req; // echo the real requirement, signed over the wrong name
		const v = await seller.verifyPayment({ paymentHeader: header(wrongDomain), requirements: [req] });
		assert.equal(v.ok, false);
		assert.equal(v.status, 402);
	});

	test('the HTTP facilitator client path works end to end (/supported, /verify, /settle over HTTP)', async () => {
		const sim = createSimFacilitator();
		const fac = await serveFacilitator(sim.client);
		const seller = createX402Server({ facilitator: fac.url });
		const route = seller.paid({ price: '10000', payTo: { base: PAY_TO } }, async (_req, res) => res.end('ok'));
		const srv = await serve(route);
		try {
			const buyer = await funded(sim);
			const { paymentRequired } = await challengeOf(`${srv.base}/x`);
			const res = await fetch(`${srv.base}/x`, { headers: { 'PAYMENT-SIGNATURE': header(await officialPayload(paymentRequired, buyer)) } });
			assert.equal(res.status, 200);
			assert.equal(await res.text(), 'ok');
			assert.equal(sim.calls.settle, 1);
		} finally {
			await srv.close();
			await fac.close();
		}
	});

	test('fetch-style adapter: 402 then paid Response with PAYMENT-RESPONSE', async () => {
		const sim = createSimFacilitator();
		const seller = createX402Server({ facilitatorClient: sim.client });
		const route = seller.paid({ price: '10000', payTo: { base: PAY_TO }, adapter: fetchAdapter }, async (_req, payment) => ({ hello: payment.payer }));
		const unpaid = await route(new Request('https://api.example.com/f'));
		assert.equal(unpaid.status, 402);
		const pr = JSON.parse(Buffer.from(unpaid.headers.get('payment-required'), 'base64').toString());
		const buyer = await funded(sim);
		const paidRes = await route(new Request('https://api.example.com/f', { headers: { 'PAYMENT-SIGNATURE': header(await officialPayload(pr, buyer)) } }));
		assert.equal(paidRes.status, 200);
		assert.deepEqual(await paidRes.json(), { hello: buyer.address });
		assert.equal(decodePaymentResponseHeader(paidRes.headers.get('payment-response')).success, true);
	});
});

describe('attacks A2–A14', () => {
	async function attempt(route, hdrs, path = '/paid') {
		const srv = await serve(route);
		try {
			const res = await fetch(`${srv.base}${path}`, { headers: hdrs });
			return { status: res.status, body: await res.text(), headers: res.headers };
		} finally {
			await srv.close();
		}
	}

	test('A2: malformed base64, malformed JSON, non-object and oversized headers → 400, no crash, no work', async () => {
		const { route, runs, sim } = setup();
		for (const bad of ['%%%not-base64%%%', Buffer.from('{not json').toString('base64'), Buffer.from('[1,2]').toString('base64'), Buffer.from('{"x402Version":2}').toString('base64')]) {
			const r = await attempt(route, { 'PAYMENT-SIGNATURE': bad });
			assert.equal(r.status, 400, bad.slice(0, 20));
			assert.ok(r.headers.get('payment-required'), 'still tells the buyer how to pay');
		}
		// Oversized: Node's own 16 KB header limit answers 431 first; the library
		// limit also holds for runtimes without one (fetch adapter, raw use).
		const big = 'A'.repeat(MAX_PAYMENT_HEADER_BYTES + 4);
		const viaHttp = await attempt(route, { 'PAYMENT-SIGNATURE': big });
		assert.ok([400, 431].includes(viaHttp.status), String(viaHttp.status));
		const fetchRoute = createX402Server({ facilitatorClient: sim.client }).paid({ price: '10000', payTo: { base: PAY_TO }, adapter: fetchAdapter }, async () => 'never');
		const viaFetch = await fetchRoute(new Request('https://api.example.com/p', { headers: { 'PAYMENT-SIGNATURE': big } }));
		assert.equal(viaFetch.status, 400);
		assert.equal((await viaFetch.json()).error, 'invalid_payload');
		assert.equal(runs(), 0);
		assert.equal(sim.calls.verify, 0);
	});

	async function signedFor(mutate, opts = {}) {
		const ctx = setup(opts);
		const buyer = await funded(ctx.sim);
		const real = buildChallenge({ price: '10000', payTo: { base: PAY_TO } });
		const pr = JSON.parse(JSON.stringify(real));
		mutate(pr.accepts[0]);
		const payload = await officialPayload(pr, buyer);
		const r = await attempt(ctx.route, { 'PAYMENT-SIGNATURE': header(payload) });
		return { ...r, ctx };
	}

	test('A3: accepted.amount one atomic unit low → rejected before the facilitator, no work', async () => {
		const r = await signedFor((a) => { a.amount = '9999'; });
		assert.equal(r.status, 402);
		assert.equal(JSON.parse(r.body).error, 'invalid_payment_requirements');
		assert.equal(r.ctx.runs(), 0);
		assert.equal(r.ctx.sim.calls.verify, 0);
	});

	test('A3b: honest `accepted` echo but the signed value is one unit low → facilitator rejects, no work', async () => {
		const ctx = setup();
		const buyer = await funded(ctx.sim);
		const req = buildChallenge({ price: '10000', payTo: { base: PAY_TO } }).accepts[0];
		const p = await manualPayload(req, buyer, { value: '9999' });
		const r = await attempt(ctx.route, { 'PAYMENT-SIGNATURE': header(p) });
		assert.equal(r.status, 402);
		assert.equal(ctx.runs(), 0);
		assert.equal(ctx.sim.calls.settle, 0);
	});

	test('A4: accepted.payTo changed to the attacker → rejected', async () => {
		const r = await signedFor((a) => { a.payTo = ATTACKER; });
		assert.equal(r.status, 402);
		assert.equal(r.ctx.runs(), 0);
		assert.equal(r.ctx.sim.calls.verify, 0, 'rejected by the seller before the facilitator');
	});

	test('A4b: honest echo, authorization.to is the attacker → facilitator rejects', async () => {
		const ctx = setup();
		const buyer = await funded(ctx.sim);
		const req = buildChallenge({ price: '10000', payTo: { base: PAY_TO } }).accepts[0];
		const r = await attempt(ctx.route, { 'PAYMENT-SIGNATURE': header(await manualPayload(req, buyer, { to: ATTACKER })) });
		assert.equal(r.status, 402);
		assert.equal(ctx.runs(), 0);
	});

	test('A5: a look-alike token as the asset → rejected', async () => {
		const r = await signedFor((a) => { a.asset = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02914'; });
		assert.equal(r.status, 402);
		assert.equal(r.ctx.runs(), 0);
		assert.equal(r.ctx.sim.calls.verify, 0, 'rejected by the seller before the facilitator');
	});

	test('A6: a Base Sepolia (testnet) payment to a mainnet route → rejected', async () => {
		const r = await signedFor((a) => {
			a.network = 'eip155:84532';
			a.asset = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';
			a.extra = { name: 'USDC', version: '2' };
		});
		assert.equal(r.status, 402);
		assert.equal(r.ctx.runs(), 0);
		assert.equal(r.ctx.sim.calls.verify, 0, 'rejected by the seller before the facilitator');
	});

	test('A7: signature by a different key than `from` → rejected, no work, no settle', async () => {
		const ctx = setup();
		const victim = await funded(ctx.sim);
		const attacker = newAccount();
		const req = buildChallenge({ price: '10000', payTo: { base: PAY_TO } }).accepts[0];
		const p = await manualPayload(req, attacker, { from: victim.address });
		const r = await attempt(ctx.route, { 'PAYMENT-SIGNATURE': header(p) });
		assert.equal(r.status, 402);
		assert.equal(ctx.runs(), 0);
		assert.equal(ctx.sim.calls.settle, 0);
		assert.equal(ctx.sim.usdc.balanceOf(victim.address), 1_000_000n);
	});

	test('A8: expired validBefore, future validAfter and an over-long window → rejected locally', async () => {
		const now = Math.floor(Date.now() / 1000);
		for (const [o, code] of [
			[{ validBefore: String(now - 1) }, 'invalid_exact_evm_payload_authorization_valid_before'],
			[{ validAfter: String(now + 300) }, 'invalid_exact_evm_payload_authorization_valid_after'],
			[{ validBefore: String(now + 86_400) }, 'invalid_exact_evm_payload_authorization_valid_before'],
		]) {
			const ctx = setup();
			const buyer = await funded(ctx.sim);
			const req = buildChallenge({ price: '10000', payTo: { base: PAY_TO } }).accepts[0];
			const r = await attempt(ctx.route, { 'PAYMENT-SIGNATURE': header(await manualPayload(req, buyer, o)) });
			assert.equal(r.status, 402, JSON.stringify(o));
			assert.equal(JSON.parse(r.body).error, code);
			assert.equal(ctx.sim.calls.verify, 0);
			assert.equal(ctx.runs(), 0);
		}
	});

	test('A9: the same payment replayed after success → rejected, no second response', async () => {
		const ctx = setup();
		const buyer = await funded(ctx.sim);
		const srv = await serve(ctx.route);
		try {
			const { paymentRequired } = await challengeOf(`${srv.base}/paid`);
			const h = header(await officialPayload(paymentRequired, buyer));
			const first = await fetch(`${srv.base}/paid`, { headers: { 'PAYMENT-SIGNATURE': h } });
			assert.equal(first.status, 200);
			await first.text();
			const second = await fetch(`${srv.base}/paid`, { headers: { 'PAYMENT-SIGNATURE': h } });
			assert.equal(second.status, 402);
			assert.doesNotMatch(await second.text(), /the paid content/);
			assert.equal(ctx.runs(), 1);
		} finally {
			await srv.close();
		}
	});

	test('A9b: replay after the seller restarts (fresh replay store) is still refused by the chain nonce', async () => {
		const sim = createSimFacilitator();
		const buyer = await funded(sim);
		const mk = () => createX402Server({ facilitatorClient: sim.client }).paid({ price: '10000', payTo: { base: PAY_TO } }, async (_q, res) => res.end('content'));
		const req = buildChallenge({ price: '10000', payTo: { base: PAY_TO } });
		const h = header(await officialPayload(req, buyer));
		const a = await attempt(mk(), { 'PAYMENT-SIGNATURE': h });
		assert.equal(a.status, 200);
		const b = await attempt(mk(), { 'PAYMENT-SIGNATURE': h });
		assert.equal(b.status, 402);
		assert.notEqual(b.body, 'content');
	});

	test('A10: the same payment sent 5× concurrently → exactly one 200, handler runs once', async () => {
		let release;
		const gate = new Promise((r) => { release = r; });
		const ctx = setup({ handler: async (_req, res) => { ctx.countRun(); await gate; res.end('the paid content'); } });
		const buyer = await funded(ctx.sim);
		const srv = await serve(ctx.route);
		try {
			const { paymentRequired } = await challengeOf(`${srv.base}/paid`);
			const h = header(await officialPayload(paymentRequired, buyer));
			const all = Array.from({ length: 5 }, () => fetch(`${srv.base}/paid`, { headers: { 'PAYMENT-SIGNATURE': h } }).then(async (r) => ({ s: r.status, b: await r.text() })));
			setTimeout(release, 50);
			const results = await Promise.all(all);
			assert.equal(results.filter((r) => r.s === 200).length, 1, JSON.stringify(results.map((r) => r.s)));
			assert.equal(results.filter((r) => r.b.includes('the paid content')).length, 1);
			assert.equal(ctx.runs(), 1);
			assert.equal(ctx.sim.calls.settle, 1);
		} finally {
			await srv.close();
		}
	});

	test('A11: a payment made for route A (cheap) does not unlock route B (expensive)', async () => {
		const sim = createSimFacilitator();
		const seller = createX402Server({ facilitatorClient: sim.client });
		const cheap = seller.paid({ price: '1000', payTo: { base: PAY_TO } }, async (_q, res) => res.end('cheap'));
		let expensiveRuns = 0;
		const expensive = seller.paid({ price: '5000000', payTo: { base: PAY_TO } }, async (_q, res) => { expensiveRuns++; res.end('expensive'); });
		const buyer = await funded(sim);
		const cheapPr = buildChallenge({ price: '1000', payTo: { base: PAY_TO } });
		const r = await attempt(expensive, { 'PAYMENT-SIGNATURE': header(await officialPayload(cheapPr, buyer)) });
		assert.equal(r.status, 402);
		assert.equal(JSON.parse(r.body).error, 'invalid_payment_requirements');
		assert.equal(expensiveRuns, 0);
		assert.equal(sim.calls.verify, 0);
		assert.ok(cheap);
	});

	test('A12: settle returns success:false → 402 with a failing PAYMENT-RESPONSE and no paid content', async () => {
		const ctx = setup({ hooks: { settle: async (_p, _r) => ({ success: false, errorReason: 'insufficient_funds', transaction: '', network: 'eip155:8453' }) } });
		const buyer = await funded(ctx.sim);
		const pr = buildChallenge({ price: '10000', payTo: { base: PAY_TO } });
		const r = await attempt(ctx.route, { 'PAYMENT-SIGNATURE': header(await officialPayload(pr, buyer)) });
		assert.equal(r.status, 402);
		assert.doesNotMatch(r.body, /the paid content/);
		const pres = decodePaymentResponseHeader(r.headers.get('payment-response'));
		assert.equal(pres.success, false);
		assert.equal(pres.errorReason, 'insufficient_funds');
	});

	test('A12b: settle throws (facilitator down/timeout) → 503, no paid content, payment stays reserved', async () => {
		const ctx = setup({ hooks: { settle: async () => { throw new Error('socket hang up'); } } });
		const buyer = await funded(ctx.sim);
		const pr = buildChallenge({ price: '10000', payTo: { base: PAY_TO } });
		const h = header(await officialPayload(pr, buyer));
		const r = await attempt(ctx.route, { 'PAYMENT-SIGNATURE': h });
		assert.equal(r.status, 503);
		assert.doesNotMatch(r.body, /the paid content/);
		const again = await attempt(ctx.route, { 'PAYMENT-SIGNATURE': h });
		assert.equal(JSON.parse(again.body).error, 'duplicate_payment', 'an uncertain settlement is not retried blindly');
		assert.equal(ctx.runs(), 1);
	});

	test('A12c: settlement_pending → 402 carrying the pending tx hash, no content, never re-run', async () => {
		const tx = `0x${'ab'.repeat(32)}`;
		const ctx = setup({ hooks: { settle: async () => ({ success: false, errorReason: 'settlement_pending', transaction: tx, network: 'eip155:8453' }) } });
		const buyer = await funded(ctx.sim);
		const pr = buildChallenge({ price: '10000', payTo: { base: PAY_TO } });
		const h = header(await officialPayload(pr, buyer));
		const r = await attempt(ctx.route, { 'PAYMENT-SIGNATURE': h });
		assert.equal(r.status, 402);
		assert.doesNotMatch(r.body, /the paid content/);
		const pres = decodePaymentResponseHeader(r.headers.get('payment-response'));
		assert.equal(pres.errorReason, 'settlement_pending');
		assert.equal(pres.transaction, tx);
		const again = await attempt(ctx.route, { 'PAYMENT-SIGNATURE': h });
		assert.equal(JSON.parse(again.body).error, 'duplicate_payment');
	});

	test('A12d: facilitator /verify unreachable → 503, no work', async () => {
		const ctx = setup({ hooks: { verify: async () => { throw new Error('ECONNREFUSED'); } } });
		const buyer = await funded(ctx.sim);
		const pr = buildChallenge({ price: '10000', payTo: { base: PAY_TO } });
		const r = await attempt(ctx.route, { 'PAYMENT-SIGNATURE': header(await officialPayload(pr, buyer)) });
		assert.equal(r.status, 503);
		assert.equal(ctx.runs(), 0);
	});

	test('A12e: settle "succeeds" without a transaction hash → treated as not settled', async () => {
		const ctx = setup({ hooks: { settle: async () => ({ success: true, transaction: '', network: 'eip155:8453', payer: ATTACKER }) } });
		const buyer = await funded(ctx.sim);
		const pr = buildChallenge({ price: '10000', payTo: { base: PAY_TO } });
		const r = await attempt(ctx.route, { 'PAYMENT-SIGNATURE': header(await officialPayload(pr, buyer)) });
		assert.equal(r.status, 503);
		assert.doesNotMatch(r.body, /the paid content/);
	});

	test('A13: x402Version 1 in PAYMENT-SIGNATURE, or a v1 X-PAYMENT header → invalid_x402_version', async () => {
		const ctx = setup();
		const buyer = await funded(ctx.sim);
		const pr = buildChallenge({ price: '10000', payTo: { base: PAY_TO } });
		const p = await officialPayload(pr, buyer);
		const v1 = { ...p, x402Version: 1 };
		const a = await attempt(ctx.route, { 'PAYMENT-SIGNATURE': header(v1) });
		assert.equal(a.status, 402);
		assert.equal(JSON.parse(a.body).error, 'invalid_x402_version');
		const b = await attempt(ctx.route, { 'X-PAYMENT': header(p) });
		assert.equal(b.status, 402);
		assert.equal(JSON.parse(b.body).error, 'invalid_x402_version');
		assert.equal(ctx.runs(), 0);
	});

	test('A14: a price injected via query, header or body is ignored', async () => {
		const ctx = setup();
		const srv = await serve(ctx.route);
		try {
			const { paymentRequired } = await challengeOf(`${srv.base}/paid?price=1&amount=1`, {
				method: 'POST', headers: { 'x-price': '1', amount: '1', 'content-type': 'application/json' }, body: JSON.stringify({ price: '1', amount: '1' }),
			});
			assert.equal(paymentRequired.accepts[0].amount, '10000');
			const buyer = await funded(ctx.sim);
			const cheap = JSON.parse(JSON.stringify(paymentRequired));
			cheap.accepts[0].amount = '1';
			const r = await fetch(`${srv.base}/paid?price=1`, { headers: { 'PAYMENT-SIGNATURE': header(await officialPayload(cheap, buyer)), 'x-price': '1' } });
			assert.equal(r.status, 402);
			assert.equal(ctx.runs(), 0);
			assert.equal(ctx.sim.calls.verify, 0);
		} finally {
			await srv.close();
		}
	});

	// A naive facilitator that approves and settles anything (no nonce or
	// in-flight dedupe of its own) isolates the seller's replay defense.
	const naive = () => {
		let n = 0;
		return {
			verify: async (p) => ({ isValid: true, payer: p.payload.authorization.from }),
			settle: async (p) => ({ success: true, transaction: `0x${(++n).toString(16).padStart(64, '0')}`, network: 'eip155:8453', payer: p.payload.authorization.from }),
		};
	};

	test('A9 (seller-side): replay after success is refused even when the facilitator would settle it again', async () => {
		const ctx = setup({ hooks: naive() });
		const buyer = await funded(ctx.sim);
		const h = header(await officialPayload(buildChallenge({ price: '10000', payTo: { base: PAY_TO } }), buyer));
		const a = await attempt(ctx.route, { 'PAYMENT-SIGNATURE': h });
		assert.equal(a.status, 200);
		const b = await attempt(ctx.route, { 'PAYMENT-SIGNATURE': h });
		assert.equal(b.status, 402);
		assert.equal(JSON.parse(b.body).error, 'duplicate_payment');
		assert.equal(ctx.runs(), 1);
		assert.equal(ctx.sim.calls.settle, 1);
	});

	test('A10 (seller-side): 5 concurrent copies against a facilitator with no dedupe → exactly one 200', async () => {
		let release;
		const gate = new Promise((r) => { release = r; });
		const ctx = setup({ hooks: naive(), handler: async (_req, res) => { ctx.countRun(); await gate; res.end('the paid content'); } });
		const buyer = await funded(ctx.sim);
		const h = header(await officialPayload(buildChallenge({ price: '10000', payTo: { base: PAY_TO } }), buyer));
		const srv = await serve(ctx.route);
		try {
			const all = Array.from({ length: 5 }, () => fetch(`${srv.base}/paid`, { headers: { 'PAYMENT-SIGNATURE': h } }).then(async (r) => ({ s: r.status, b: await r.text() })));
			setTimeout(release, 100);
			const results = await Promise.all(all);
			assert.equal(results.filter((r) => r.s === 200).length, 1, JSON.stringify(results.map((r) => r.s)));
			assert.equal(ctx.runs(), 1);
			assert.equal(ctx.sim.calls.settle, 1);
		} finally {
			await srv.close();
		}
	});
});

describe('handler outcomes', () => {
	test('a handler that throws → 500, nothing settled, and the same payment can be retried', async () => {
		let fail = true;
		const ctx = setup({ handler: async (_req, res) => { if (fail) throw Object.assign(new Error('upstream down'), { status: 502 }); res.end('the paid content'); } });
		const buyer = await funded(ctx.sim);
		const h = header(await officialPayload(buildChallenge({ price: '10000', payTo: { base: PAY_TO } }), buyer));
		const srv = await serve(ctx.route);
		try {
			const a = await fetch(`${srv.base}/p`, { headers: { 'PAYMENT-SIGNATURE': h } });
			assert.equal(a.status, 502);
			assert.equal(ctx.sim.calls.settle, 0);
			fail = false;
			const b = await fetch(`${srv.base}/p`, { headers: { 'PAYMENT-SIGNATURE': h } });
			assert.equal(b.status, 200);
			assert.equal(await b.text(), 'the paid content');
			assert.equal(ctx.sim.calls.settle, 1);
		} finally {
			await srv.close();
		}
	});

	test('a handler that answers ≥ 400 is passed through and not charged', async () => {
		const ctx = setup({ handler: async (_req, res) => { res.statusCode = 503; res.end('{"error":"busy"}'); } });
		const buyer = await funded(ctx.sim);
		const srv = await serve(ctx.route);
		try {
			const h = header(await officialPayload(buildChallenge({ price: '10000', payTo: { base: PAY_TO } }), buyer));
			const r = await fetch(`${srv.base}/p`, { headers: { 'PAYMENT-SIGNATURE': h } });
			assert.equal(r.status, 503);
			assert.equal(r.headers.get('payment-response'), null);
			assert.equal(ctx.sim.calls.settle, 0);
			assert.equal(ctx.sim.usdc.balanceOf(buyer.address), 1_000_000n);
		} finally {
			await srv.close();
		}
	});

	test('streaming: true settles before the handler writes and sends the receipt header up front', async () => {
		const sim = createSimFacilitator();
		const seller = createX402Server({ facilitatorClient: sim.client });
		let settledBeforeWrite = null;
		const route = seller.paid({ price: '10000', payTo: { base: PAY_TO }, streaming: true }, async (_req, res) => {
			settledBeforeWrite = sim.calls.settle === 1;
			res.write('chunk1-');
			res.end('chunk2');
		});
		const buyer = await funded(sim);
		const srv = await serve(route);
		try {
			const r = await fetch(`${srv.base}/s`, { headers: { 'PAYMENT-SIGNATURE': header(await officialPayload(buildChallenge({ price: '10000', payTo: { base: PAY_TO } }), buyer)) } });
			assert.equal(r.status, 200);
			assert.equal(await r.text(), 'chunk1-chunk2');
			assert.equal(settledBeforeWrite, true);
			assert.equal(decodePaymentResponseHeader(r.headers.get('payment-response')).success, true);
		} finally {
			await srv.close();
		}
	});
});

describe('platform fee', () => {
	test('feeSplit carves the fee out of the price and clamps to 10%', () => {
		assert.deepEqual(feeSplit('1000000', 250, 'T'), { price: '1000000', net: '975000', fee: '25000', bps: 250, recipient: 'T' });
		assert.equal(feeSplit('1000000', 5000, 'T').bps, 1000);
		assert.equal(feeSplit('1000000', 0, 'T'), null);
		assert.equal(feeSplit('1', 250, 'T'), null);
		assert.equal(feeSplit('1000000', 250, ''), null);
	});

	test('ledger mode (default): payTo receives 100% on chain; the fee is a record handed to the handler and onSettled', async () => {
		const sim = createSimFacilitator();
		const seller = createX402Server({ facilitatorClient: sim.client });
		let seen;
		let settled;
		const route = seller.paid(
			{ price: '1000000', payTo: { base: PAY_TO }, feeBps: 250, feeTo: ATTACKER, onSettled: (r) => { settled = r; } },
			async (_req, res, payment) => { seen = payment.fee; res.end('ok'); },
		);
		const buyer = await funded(sim, 2_000_000n);
		const srv = await serve(route);
		try {
			const { paymentRequired } = await challengeOf(`${srv.base}/x`);
			assert.equal(paymentRequired.fee, undefined);
			assert.equal(paymentRequired.accepts[0].amount, '1000000', 'buyer price is not marked up');
			const r = await fetch(`${srv.base}/x`, { headers: { 'PAYMENT-SIGNATURE': header(await officialPayload(paymentRequired, buyer)) } });
			assert.equal(r.status, 200);
			assert.deepEqual(seen, { price: '1000000', net: '975000', fee: '25000', bps: 250, recipient: ATTACKER, mode: 'ledger' });
			assert.equal(settled.fee.mode, 'ledger');
			assert.equal(sim.usdc.balanceOf(PAY_TO), 1_000_000n, 'all of it went to payTo');
			assert.equal(sim.usdc.balanceOf(ATTACKER), 0n, 'nothing moved to feeTo: ledger mode is bookkeeping');
		} finally {
			await srv.close();
		}
	});

	test('split mode is refused on EVM lanes (exact has one payTo)', () => {
		const seller = createX402Server({ facilitatorClient: createSimFacilitator().client });
		assert.throws(() => seller.paid({ price: '1000000', payTo: { base: PAY_TO }, feeBps: 250, feeTo: ATTACKER, feeMode: 'split' }, () => {}), /Solana lanes only/);
	});

	test('split mode on Solana puts the fee leg in extra.splits and requires a split-capable facilitator', async () => {
		const c = buildChallenge({ price: '1000000', payTo: { solana: SOL_PAY_TO }, feePayer: SOL_FEE_PAYER, fee: { mode: 'split', bps: 250, to: SOL_TREASURY } });
		assert.deepEqual(c.accepts[0].extra, { feePayer: SOL_FEE_PAYER, splits: [{ payTo: SOL_TREASURY, amount: '25000' }] });
		assert.equal(c.accepts[0].amount, '1000000');
		// A facilitator whose /supported lacks extra.maxSplits → 500 before any 402 is issued.
		const noSplit = { getSupported: async () => ({ kinds: [{ x402Version: 2, scheme: 'exact', network: NETWORK_SOLANA_MAINNET, extra: { feePayer: SOL_FEE_PAYER } }], extensions: [], signers: {} }), verify: async () => { throw new Error('unreachable'); }, settle: async () => { throw new Error('unreachable'); } };
		const seller = createX402Server({ facilitatorClient: noSplit });
		const route = seller.paid({ price: '1000000', payTo: { solana: SOL_PAY_TO }, feePayer: SOL_FEE_PAYER, feeBps: 250, feeTo: SOL_TREASURY, feeMode: 'split', adapter: fetchAdapter }, async () => ({ ok: true }));
		const r = await route(new Request('https://api.example.com/s'));
		assert.equal(r.status, 500);
		assert.equal((await r.json()).error, 'split_unsupported');
		// With maxSplits advertised, the 402 carries the split.
		const withSplit = { ...noSplit, getSupported: async () => ({ kinds: [{ x402Version: 2, scheme: 'exact', network: NETWORK_SOLANA_MAINNET, extra: { feePayer: SOL_FEE_PAYER, maxSplits: 4 } }], extensions: [], signers: {} }) };
		const route2 = createX402Server({ facilitatorClient: withSplit }).paid({ price: '1000000', payTo: { solana: SOL_PAY_TO }, feePayer: SOL_FEE_PAYER, feeBps: 250, feeTo: SOL_TREASURY, feeMode: 'split', adapter: fetchAdapter }, async () => ({ ok: true }));
		const r2 = await route2(new Request('https://api.example.com/s'));
		assert.equal(r2.status, 402);
		const pr = JSON.parse(Buffer.from(r2.headers.get('payment-required'), 'base64').toString());
		assert.deepEqual(pr.accepts[0].extra.splits, [{ payTo: SOL_TREASURY, amount: '25000' }]);
	});

	test('Solana accepts: a payment echoing a different fee payer or mint does not match', async () => {
		const seller = createX402Server({ facilitatorClient: createSimFacilitator().client });
		const req = buildChallenge({ price: '10000', payTo: { solana: SOL_PAY_TO }, feePayer: SOL_FEE_PAYER }).accepts[0];
		for (const tamper of [{ extra: { feePayer: SOL_PAY_TO } }, { asset: 'So11111111111111111111111111111111111111112' }, { payTo: SOL_TREASURY }]) {
			const p = { x402Version: 2, accepted: { ...req, ...tamper }, payload: { transaction: 'AAAA' } };
			const v = await seller.verifyPayment({ paymentHeader: header(p), requirements: [req] });
			assert.equal(v.ok, false, JSON.stringify(tamper));
			assert.equal(v.code, 'invalid_payment_requirements');
		}
	});
});

describe('post-quantum receipts (offer-receipt extension, JWS ML-DSA-65)', () => {
	const ORIGIN = 'https://api.example.com';
	const KID = 'did:web:api.example.com#x402-receipts';

	async function paidWithReceipts(keys, extra = {}) {
		const sim = createSimFacilitator();
		const signer = createPqJwsSigner({ kid: KID, ...keys });
		const seller = createX402Server({ facilitatorClient: sim.client, receipts: { signer, ...extra } });
		const route = seller.paid({ price: '10000', payTo: { base: PAY_TO }, publicOrigin: ORIGIN }, async (_q, res) => res.end('content'));
		const buyer = await funded(sim);
		const srv = await serve(route);
		try {
			const { paymentRequired } = await challengeOf(`${srv.base}/report?x=1`, { headers: { host: 'evil.example' } });
			const r = await fetch(`${srv.base}/report?x=1`, { headers: { 'PAYMENT-SIGNATURE': header(await officialPayload(paymentRequired, buyer)), host: 'evil.example' } });
			assert.equal(r.status, 200);
			return { buyer, paymentRequired, settle: decodePaymentResponseHeader(r.headers.get('payment-response')) };
		} finally {
			await srv.close();
		}
	}

	test('seller issues an ML-DSA-65 JWS receipt with exactly the normative payload fields', async () => {
		const keys = generateReceiptKeys();
		const { buyer, settle } = await paidWithReceipts(keys);
		const rec = settle.extensions['offer-receipt'].info.receipt;
		assert.equal(rec.format, 'jws');
		assert.equal(rec.payload, undefined, 'JWS receipts omit payload (§3.1.1)');
		const { header: h, payload } = verifyPqJws(rec.signature, { publicKey: keys.publicKey, kid: KID });
		assert.deepEqual(h, { alg: ALG_ML_DSA_65, kid: KID });
		assert.deepEqual(Object.keys(payload).sort(), ['issuedAt', 'network', 'payer', 'resourceUrl', 'version'], 'privacy-minimal: no transaction by default');
		assert.equal(payload.version, 1);
		assert.equal(payload.network, 'eip155:8453');
		assert.equal(payload.payer, buyer.address);
		assert.equal(payload.resourceUrl, `${ORIGIN}/report?x=1`, 'URL comes from publicOrigin, not the spoofable Host header');
		assert.ok(Math.abs(payload.issuedAt - Date.now() / 1000) < 30);
		// The JWS payload is JCS (sorted keys, no whitespace).
		const raw = Buffer.from(rec.signature.split('.')[1], 'base64url').toString();
		assert.equal(raw, JSON.stringify(Object.fromEntries(Object.entries(payload).sort(([a], [b]) => (a < b ? -1 : 1)))));
	});

	test('includeTxHash adds the transaction; a tampered payload or a foreign key fails verification', async () => {
		const keys = generateReceiptKeys();
		const { settle } = await paidWithReceipts(keys, { includeTxHash: true });
		const jws = settle.extensions['offer-receipt'].info.receipt.signature;
		assert.equal(verifyPqJws(jws, { publicKey: keys.publicKey }).payload.transaction, settle.transaction);
		const [h, p, s] = jws.split('.');
		const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p, 'base64url')), payer: ATTACKER })).toString('base64url');
		assert.throws(() => verifyPqJws(`${h}.${forged}.${s}`, { publicKey: keys.publicKey }), /does not verify/);
		assert.throws(() => verifyPqJws(jws, { publicKey: generateReceiptKeys().publicKey }), /does not verify/);
		assert.throws(() => verifyPqJws(jws, { publicKey: keys.publicKey, kid: 'did:web:other#k' }), /not the expected/);
	});

	test('hybrid ML-DSA-65 + Ed25519: both halves must verify', async () => {
		const keys = generateReceiptKeys({ hybrid: true });
		const { settle } = await paidWithReceipts(keys);
		const jws = settle.extensions['offer-receipt'].info.receipt.signature;
		const v = verifyPqJws(jws, { publicKey: keys.publicKey, edPublicKey: keys.edPublicKey });
		assert.equal(v.header.alg, ALG_HYBRID);
		const [h, p, s] = jws.split('.');
		const sig = Buffer.from(s, 'base64url');
		const flipLast = Buffer.from(sig); flipLast[flipLast.length - 1] ^= 1; // corrupt the Ed25519 half
		assert.throws(() => verifyPqJws(`${h}.${p}.${flipLast.toString('base64url')}`, { publicKey: keys.publicKey, edPublicKey: keys.edPublicKey }), /ed25519=false/);
		const flipFirst = Buffer.from(sig); flipFirst[10] ^= 1; // corrupt the ML-DSA half
		assert.throws(() => verifyPqJws(`${h}.${p}.${flipFirst.toString('base64url')}`, { publicKey: keys.publicKey, edPublicKey: keys.edPublicKey }), /ml-dsa=false/);
		assert.throws(() => verifyPqJws(jws, { publicKey: keys.publicKey }), /edPublicKey/);
	});

	test('signOffers: the 402 carries an ML-DSA-signed offer per accept with the normative fields', async () => {
		const keys = generateReceiptKeys();
		const { paymentRequired } = await paidWithReceipts(keys, { signOffers: true, offerValiditySeconds: 120 });
		const offers = paymentRequired.extensions['offer-receipt'].info.offers;
		assert.equal(offers.length, paymentRequired.accepts.length);
		const { payload } = verifyPqJws(offers[0].signature, { publicKey: keys.publicKey });
		const a = paymentRequired.accepts[offers[0].acceptIndex];
		assert.deepEqual(
			{ scheme: payload.scheme, network: payload.network, asset: payload.asset, payTo: payload.payTo, amount: payload.amount },
			{ scheme: a.scheme, network: a.network, asset: a.asset, payTo: a.payTo, amount: a.amount },
		);
		assert.equal(payload.version, 1);
		assert.equal(payload.resourceUrl, `${ORIGIN}/report?x=1`);
		assert.ok(payload.validUntil > Date.now() / 1000);
	});

	test('receipts without a trusted resource URL are refused at configuration time', () => {
		const seller = createX402Server({ facilitatorClient: createSimFacilitator().client, receipts: { signer: createPqJwsSigner({ kid: KID, ...generateReceiptKeys() }) } });
		assert.throws(() => seller.paid({ price: '1', payTo: { base: PAY_TO } }, () => {}), /trusted resource URL/);
	});

	test('didDocument publishes the ML-DSA key as an AKP JWK (and the Ed25519 half as OKP)', () => {
		const keys = generateReceiptKeys({ hybrid: true });
		const doc = didDocument({ did: 'did:web:api.example.com', publicKey: keys.publicKey, edPublicKey: keys.edPublicKey });
		assert.equal(doc.verificationMethod[0].id, KID);
		assert.equal(doc.verificationMethod[0].publicKeyJwk.kty, 'AKP');
		assert.equal(Buffer.from(doc.verificationMethod[0].publicKeyJwk.pub, 'base64url').length, 1952);
		assert.equal(doc.verificationMethod[1].publicKeyJwk.crv, 'Ed25519');
	});
});

test('BASE_USDC in the simulator is the real Base mainnet USDC address', () => {
	assert.equal(BASE_USDC, '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913');
});
