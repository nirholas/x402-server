// Meter an existing Express API with x402 v2.
//
//   npm i express
//   PAY_TO_BASE=0xYourPayout node examples/express-metered-api.mjs
//   curl -i -X POST localhost:3000/v1/embed -H 'content-type: application/json' -d '{"text":"hi"}'
//   → 402 with a PAYMENT-REQUIRED header (base64 PaymentRequired)
//
// A buyer using @x402/fetch or @three-ws/x402-fetch pays it automatically.
// This talks to the real facilitator in X402_FACILITATOR_URL (default PayAI):
// a paid call moves real USDC on Base mainnet.

import express from 'express';
import { createX402Server } from '@three-ws/x402-server';

const payTo = process.env.PAY_TO_BASE;
if (!payTo) throw new Error('set PAY_TO_BASE to the address that should receive USDC on Base');

const seller = createX402Server({ facilitator: process.env.X402_FACILITATOR_URL });
const app = express();
app.use(express.json());

app.post('/v1/embed', seller.paid(
	{
		price: '2000', // $0.002 (6-decimal USDC atomics)
		payTo: { base: payTo },
		description: 'Text embedding',
		onSettled: (s) => console.log('settled', s.network, s.transaction),
	},
	// The response is buffered and released only after settlement succeeds.
	async (req, res, payment) => {
		res.json({ vector: await embed(req.body?.text ?? ''), billedTo: payment.payer });
	},
));

const PORT = Number(process.env.PORT || 3000);
app.listen(PORT, () => console.log(`paid embed API on http://localhost:${PORT}/v1/embed`));

async function embed(text) {
	const seed = [...String(text)].reduce((a, c) => a + c.charCodeAt(0), 0);
	return Array.from({ length: 8 }, (_, i) => Number((Math.sin(seed + i) / 2 + 0.5).toFixed(4)));
}
