// The whole x402 v2 loop offline: seller (this package), buyer (the official
// @x402 client), and the official @x402/evm facilitator running against a
// SIMULATED Base-mainnet USDC ledger (test/helpers/sim-facilitator.js). The
// signatures are real; the chain is not. Run from a clone after `npm install`:
//
//   node examples/loopback-demo.mjs

import http from 'node:http';
import { createX402Server, generateReceiptKeys, createPqJwsSigner, verifyPqJws } from '../src/index.js';
import { createSimFacilitator } from '../test/helpers/sim-facilitator.js';
import { newAccount, officialPayload, header, decodePaymentRequiredHeader, decodePaymentResponseHeader } from '../test/helpers/buyer.js';

const sim = createSimFacilitator();
const keys = generateReceiptKeys();
const seller = createX402Server({
	facilitatorClient: sim.client,
	receipts: { signer: createPqJwsSigner({ kid: 'did:web:localhost#x402-receipts', ...keys }) },
});
const payTo = newAccount().address;
const route = seller.paid(
	{ price: '10000', payTo: { base: payTo }, publicOrigin: 'http://localhost' },
	async (_req, res) => res.end(JSON.stringify({ answer: 42 })),
);

const server = http.createServer(route);
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}/answer`;

const first = await fetch(url);
const pr = decodePaymentRequiredHeader(first.headers.get('payment-required'));
console.log('[buyer] 402:', pr.accepts.map((a) => `${a.amount} of ${a.asset} on ${a.network} to ${a.payTo}`));

const buyer = newAccount();
sim.usdc.mint(buyer.address, 1_000_000n);
const paid = await fetch(url, { headers: { 'PAYMENT-SIGNATURE': header(await officialPayload(pr, buyer)) } });
const settle = decodePaymentResponseHeader(paid.headers.get('payment-response'));
console.log('[buyer]', paid.status, await paid.text(), 'tx', settle.transaction);
const { header: h, payload } = verifyPqJws(settle.extensions['offer-receipt'].info.receipt.signature, keys);
console.log('[buyer] receipt', h.alg, payload);
console.log('[chain] payTo balance', sim.usdc.balanceOf(payTo).toString());
server.close();
