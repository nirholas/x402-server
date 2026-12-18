// Drive the primitives directly instead of paid(). You then own replay
// protection (reserve the payment before running the work).
//
//   PAY_TO_BASE=0xYourPayout node examples/raw-primitives.mjs

import http from 'node:http';
import { createX402Server, decodePaymentSignature, createMemoryReplayStore, replayKey } from '@three-ws/x402-server';
import { encodePaymentRequiredHeader, encodePaymentResponseHeader } from '@x402/core/http';

const seller = createX402Server();
const replay = createMemoryReplayStore();
const challenge = seller.buildChallenge({ price: '10000', payTo: { base: process.env.PAY_TO_BASE }, resourceUrl: 'http://localhost:3002/thing' });

http.createServer(async (req, res) => {
	const sig = req.headers['payment-signature'];
	if (!sig) {
		res.writeHead(402, { 'PAYMENT-REQUIRED': encodePaymentRequiredHeader(challenge), 'content-type': 'application/json' });
		return res.end(JSON.stringify(challenge));
	}
	const decoded = decodePaymentSignature(sig);
	if (!decoded.ok) { res.writeHead(decoded.status); return res.end(decoded.code); }
	const key = replayKey(decoded.paymentPayload);
	if (!replay.reserve(key, 120_000)) { res.writeHead(402); return res.end('duplicate_payment'); }
	const v = await seller.verifyPayment({ paymentHeader: sig, requirements: challenge.accepts });
	if (!v.ok) { replay.release(key); res.writeHead(v.status); return res.end(v.code); }
	const body = JSON.stringify({ thing: 'paid result' }); // do the work, keep it
	try {
		const settled = await seller.settlePayment({ verified: v });
		res.writeHead(200, { 'PAYMENT-RESPONSE': encodePaymentResponseHeader(settled), 'content-type': 'application/json' });
		res.end(body);
	} catch (err) {
		if (err.code === 'settle_failed') replay.release(key);
		res.writeHead(err.status ?? 502, err.body ? { 'PAYMENT-RESPONSE': encodePaymentResponseHeader(err.body) } : {});
		res.end(err.code);
	}
}).listen(3002, () => console.log('raw seller on http://localhost:3002/thing'));
