---
name: paywall-an-endpoint
description: Put an x402 v2 paywall in front of an HTTP endpoint with the @three-ws/x402-server library: price it in USDC on Solana, Base or Arbitrum, verify the buyer's PAYMENT-SIGNATURE through a facilitator, settle before releasing the response, refuse replays, and optionally sign post-quantum receipts. Use when a Node service should charge per call.
---

# Paywall an endpoint with @three-ws/x402-server

This plugin is a skill only. The library is the seller half of x402 v2, built on the official `@x402/core` resource server. It never signs or pays and never needs a private key. Install it in the user's Node project (Node ^22.20.0 or >=24.5.0):

```
npm install @three-ws/x402-server
```

## The one-call path: `server.paid(options, handler)`

```js
import express from 'express';
import { createX402Server } from '@three-ws/x402-server';

const seller = createX402Server({ facilitator: process.env.X402_FACILITATOR_URL });
const app = express();
app.post('/v1/embed', express.json(), seller.paid(
  {
    price: '2000',                          // atomic units (USDC has 6 decimals): $0.002
    payTo: { base: process.env.PAY_TO_BASE }, // or { solana, arbitrum }
    description: 'Text embedding',
  },
  async (req, res, payment) => res.json({ vector: await embed(req.body.text), payer: payment.payer }),
));
```

What `paid` does: 402 + `PAYMENT-REQUIRED` without payment; with `PAYMENT-SIGNATURE` it matches the buyer's `accepted` against this route's own terms, verifies with the facilitator, runs the handler with output buffered, settles, then releases the response with `PAYMENT-RESPONSE`. No content on any failure. A handler that throws or answers ≥ 400 is not charged. A replayed or concurrent duplicate payment gets `duplicate_payment`.

Rules:
- Solana lanes need `feePayer` (or `X402_FEE_PAYER_SOLANA`): the facilitator's fee-payer address.
- A platform fee (`feeBps`, `feeTo`) is a ledger record by default: payTo receives 100 % on chain. `feeMode: 'split'` makes it an on-chain split, Solana only, and only with a facilitator that advertises `maxSplits`.
- `streaming: true` settles before the handler runs. Use only for bodies that cannot be buffered.
- More than one server instance: pass a shared `replayStore` (Redis `SET NX PX`).
- Signed receipts: `createX402Server({ receipts: { signer: createPqJwsSigner({ kid, ...generateReceiptKeys() }) } })` and give each route `publicOrigin` or `resourceUrl`. Receipts are ML-DSA-65; the payment itself is not post-quantum.

## Rules for the agent

- Use real recipient addresses supplied by the user. Do not invent addresses.
- Test offline with `examples/loopback-demo.mjs` in a clone (official facilitator over a simulated USDC ledger). A real facilitator moves real funds: ask the user before pointing a route at one.
- Buyers: `@x402/fetch` or `@three-ws/x402-fetch`.
