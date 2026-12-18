# Examples — @three-ws/x402-server

Runnable examples for the seller half of x402. Each is a standalone `.mjs` file.

| File | What it shows | Run |
|---|---|---|
| [`loopback-demo.mjs`](loopback-demo.mjs) | The whole v2 loop offline: seller, the official buyer client, the official facilitator over a simulated Base USDC ledger (real signatures), and an ML-DSA-65 receipt. Start here. | `node examples/loopback-demo.mjs` (from a clone) |
| [`express-metered-api.mjs`](express-metered-api.mjs) | Meter an Express route with `paid()`. Real facilitator, real USDC. | `PAY_TO_BASE=0x… node examples/express-metered-api.mjs` |
| [`raw-primitives.mjs`](raw-primitives.mjs) | `buildChallenge` / `verifyPayment` / `settlePayment` without `paid()`, with your own replay reservation. | `PAY_TO_BASE=0x… node examples/raw-primitives.mjs` |
| [`streaming-download.mjs`](streaming-download.mjs) | `streaming: true` (settle first, then stream). | `PAY_TO_BASE=0x… node examples/streaming-download.mjs` |

## The two response modes

- **Deliver-then-settle (default).** Your handler writes its response normally
  (`res.json(...)`) or returns a value. The wrapper buffers it, settles, then
  sends it with the `PAYMENT-RESPONSE` header. A handler that throws or answers
  ≥ 400 is not charged, and a failed settlement sends a 402 with no content.
- **Settle-then-stream (`streaming: true`).** Settlement runs first, then your
  handler streams. The buyer is charged even if the stream then fails.

## Pairing with a buyer

```js
import { withX402 } from '@three-ws/x402-fetch';
const pay = withX402(walletOrPrivateKey, { maxPaymentUsd: 0.01 });
const res = await pay('http://localhost:3000/v1/embed', { method: 'POST', body });
```
