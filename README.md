<p align="center">
  <a href="https://three.ws"><img src="https://three.ws/three-ws-mcp-icon.svg" width="72" height="72" alt="three.ws" /></a>
</p>

<h1 align="center">@three-ws/x402-server</h1>

<p align="center"><strong>The merchant side of <a href="https://x402.org">x402</a> v2 on the official SDK: issue the 402, verify and settle USDC on Solana, Base and Arbitrum, refuse replays, and optionally sign post-quantum receipts.</strong></p>

<p align="center">
  <a href="https://www.npmjs.com/package/@three-ws/x402-server"><img alt="npm" src="https://img.shields.io/npm/v/@three-ws/x402-server?logo=npm&color=cb3837"></a>
  <a href="https://www.npmjs.com/package/@three-ws/x402-server"><img alt="downloads" src="https://img.shields.io/npm/dm/@three-ws/x402-server?color=cb3837"></a>
  <img alt="license" src="https://img.shields.io/npm/l/@three-ws/x402-server?color=3b82f6">
  <img alt="node" src="https://img.shields.io/node/v/@three-ws/x402-server?color=339933&logo=node.js">
</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#api">API</a> ·
  <a href="#platform-fee">Platform fee</a> ·
  <a href="#signed-receipts-post-quantum">Signed receipts</a> ·
  <a href="https://three.ws">three.ws</a>
</p>

---

> `@three-ws/x402-server` is the **seller** half of [x402](https://x402.org) v2:
> wrap a route with `paid()` and it answers an unpaid request with
> `402 Payment Required` and a base64 `PAYMENT-REQUIRED` header listing what it
> accepts. On the retry that carries a `PAYMENT-SIGNATURE` header it checks the
> payment against the terms *this route* offers, has a facilitator verify it,
> runs your handler with the output held back, settles, and only then sends the
> response with a `PAYMENT-RESPONSE` receipt. It is built on the official SDK
> (`@x402/core` `x402ResourceServer`, the `@x402/evm` and `@x402/svm` `exact`
> schemes, `@x402/extensions` offer-receipt) and adds the parts every seller
> otherwise writes by hand.

## What it adds on top of the SDK

- **One wrapper for any framework.** `paid(options, handler)` works as
  Express/Connect middleware, a Vercel or Node `http` handler, or (with
  `fetchAdapter`) a Workers/Deno/Bun/Hono `Request → Response` handler.
- **No content on any failure path.** Verify → run the handler (buffered) →
  settle → release. A handler that throws or answers ≥ 400 is not charged.
  A settlement that fails, times out or is still pending returns 402/503 with no
  paid content.
- **One payment, one response.** A replay reservation keyed by the EVM
  `(from, nonce)` or the Solana transaction makes concurrent copies of a payment
  produce exactly one `200`, even with a facilitator that does not dedupe.
- **Correct per-chain terms.** USDC on Solana, Base and Arbitrum (plus Base
  Sepolia and Solana devnet) with the EIP-712 domain each token really uses,
  checked against the deployed contracts: `"USD Coin"`/`"2"` on Base and
  Arbitrum, `"USDC"`/`"2"` on Base Sepolia. $THREE on Solana.
- **A platform fee that is what it says** (see [Platform fee](#platform-fee)).
- **Optional post-quantum signed receipts** (see [Signed receipts](#signed-receipts-post-quantum)).

## Install

```bash
npm install @three-ws/x402-server
```

Node `^22.20.0 || >=24.5.0`. ESM.

## Quick start

```js
import express from 'express';
import { createX402Server } from '@three-ws/x402-server';

const seller = createX402Server({
  facilitator: process.env.X402_FACILITATOR_URL, // default: https://facilitator.payai.network
});

const app = express();
app.get('/report', seller.paid(
  {
    price: '10000',                       // atomic units: $0.01 of 6-decimal USDC
    payTo: { base: process.env.PAY_TO_BASE },
    description: 'Daily report',
  },
  async (req, res, payment) => {
    res.json({ report: await buildReport(), paidBy: payment.payer });
  },
));
app.listen(3000);
```

The zero-config `paid`, `buildChallenge`, `verifyPayment` and `settlePayment`
exports use a shared server pointed at the default facilitator.

### Solana

```js
seller.paid({
  price: '10000',
  payTo: { solana: process.env.PAY_TO_SOLANA },
  feePayer: process.env.X402_FEE_PAYER_SOLANA, // the facilitator's fee payer
}, handler);
```

The Solana `exact` scheme needs the facilitator's fee-payer address in
`extra.feePayer`. Pass `feePayer` or set `X402_FEE_PAYER_SOLANA`; it must be the
address your facilitator's `/supported` lists. The SVM checks (exactly one
`TransferChecked` per leg into the payee's associated token account, the fee
payer never an authority or source, compute caps, duplicate-settlement cache)
run in the facilitator; this package does not parse Solana transactions.

### Fetch-style runtimes

```js
import { createX402Server, fetchAdapter } from '@three-ws/x402-server';
const seller = createX402Server();
export default {
  fetch: seller.paid(
    { price: '10000', payTo: { base: PAY_TO }, adapter: fetchAdapter },
    async (request, payment) => Response.json({ ok: true, payer: payment.payer }),
  ),
};
```

## API

### `createX402Server(options) → server`

| Option | Default | Notes |
|---|---|---|
| `facilitator` | `https://facilitator.payai.network` | Facilitator base URL for `/supported`, `/verify`, `/settle`. |
| `facilitatorClient` | — | A ready `FacilitatorClient` (a local `x402Facilitator`, a test double). Overrides `facilitator`. |
| `apiKey` | — | Bearer token sent to the facilitator. |
| `facilitatorTimeoutMs` | `30000` | Per-request facilitator timeout. |
| `replayStore` | in-memory | `{ reserve(key, ttlMs), release(key) }`. **Use a shared store (Redis `SET NX PX`, a DB unique key) when you run more than one instance.** |
| `receipts` | off | `{ signer, includeTxHash?, signOffers?, offerValiditySeconds? }`, see below. |

Returns `{ paid, buildChallenge, buildChallengeAsync, verifyPayment, settlePayment, resourceServer, replayStore }`.

### `server.paid(options, handler)`

| Option | Default | Notes |
|---|---|---|
| `price` | required | Atomic units, a positive integer string. Never read from the request. |
| `payTo` | required | Per lane: `{ solana, base, arbitrum, 'base-sepolia', 'solana-devnet' }` (CAIP-2 ids also accepted). |
| `network` | lanes present in `payTo` | Which lanes to advertise. Order: solana, solana-devnet, base, arbitrum, base-sepolia. |
| `asset` | `'usdc'` | `'usdc'`, `'three'` (Solana), or per lane. A custom EVM token must be `{ address, name, version }` (its EIP-712 domain). |
| `feePayer` | `X402_FEE_PAYER_SOLANA` | Required for Solana lanes. |
| `acceptThree`, `threeAmount` | — | Also advertise $THREE on Solana. |
| `maxTimeoutSeconds` | `60` | Also bounds the EIP-3009 `validBefore` the seller accepts (+30 s). |
| `feeBps`, `feeTo`, `feeMode` | `0`, —, `'ledger'` | See [Platform fee](#platform-fee). |
| `resourceUrl` / `publicOrigin` | from the request | The URL in the challenge and receipts. **Required when receipts are on**, so a spoofed `Host` header cannot obtain a signature over another URL. |
| `streaming` | `false` | `true` = settle **before** the handler runs and stream the body. The buyer is charged even if the handler then fails. Opt in only for bodies you cannot buffer. |
| `onSettled` | — | Called with the `SettleResponse` (plus `fee`) after settlement. Errors are swallowed. |
| `adapter` | `nodeAdapter` | `fetchAdapter` for `Request → Response` runtimes. |

The handler gets `(req, res, payment)` (Node) or `(request, payment)` (fetch),
where `payment = { payer, network, amount, asset, accept, fee? }`.

### Responses

| Situation | Status | Body / headers |
|---|---|---|
| No `PAYMENT-SIGNATURE` | 402 | `PAYMENT-REQUIRED` header + JSON body, `error: "payment_required"` |
| `X-PAYMENT` (v1) or `x402Version` ≠ 2 | 402 | `error: "invalid_x402_version"` |
| Malformed base64/JSON, > 16 KB | 400 | `error: "invalid_payload"` |
| `accepted` ≠ any requirement of this route | 402 | `error: "invalid_payment_requirements"` (facilitator not called) |
| EIP-3009 window bad | 402 | `invalid_exact_evm_payload_authorization_valid_after/_before` |
| Same payment already used or in flight | 402 | `error: "duplicate_payment"` |
| Facilitator rejects | 402 | the facilitator's `invalidReason` |
| Facilitator unreachable on verify | 503 | no work done |
| Handler throws | its `status` or 500 | not settled; the same payment can be retried |
| Handler answers ≥ 400 | passed through | not settled |
| Settle fails | 402 | failing `PAYMENT-RESPONSE`, no content |
| Settlement pending | 402 | `PAYMENT-RESPONSE` with `errorReason: "settlement_pending"` and the tx hash. Do not sign again. |
| Settle errors / times out | 503 | no content; the payment stays reserved |
| Settled | handler's status | handler's body + `PAYMENT-RESPONSE` |

Every response from `paid()` sets `Access-Control-Expose-Headers: PAYMENT-REQUIRED, PAYMENT-RESPONSE`.
Browsers also need your CORS preflight to allow the `PAYMENT-SIGNATURE` request header.

### Primitives

`buildChallenge(opts)` builds the `PaymentRequired` object.
`verifyPayment({ paymentHeader, requirements })` decodes, version-checks,
matches and verifies (stateless: no replay reservation).
`settlePayment({ verified, resourceUrl })` settles and returns the
`SettleResponse`, or throws a `ThreeWsError` with `code` `settle_failed`,
`settlement_pending` or `settle_uncertain` and the `SettleResponse` to send in `err.body`.
If you use the primitives instead of `paid()`, you own replay protection
(`createMemoryReplayStore()`, `replayKey(payload)`).

## Platform fee

An `exact` payment has **one** `payTo` on EVM chains, so a platform fee is one of two things:

- **`feeMode: 'ledger'`** (default when `feeBps > 0`): the buyer pays `price`,
  **`payTo` receives all of it on chain**, and the fee
  (`feeSplit(price, feeBps, feeTo)`) is a record passed to your handler
  (`payment.fee`) and to `onSettled`. Moving it to `feeTo` is your job.
- **`feeMode: 'split'`** (Solana only): the fee becomes an `extra.splits` leg,
  so the buyer's one transaction pays `payTo` `price − fee` and `feeTo` `fee`,
  atomically, with no extra gas for anyone. This uses the split terms of
  `@x402/svm` ≥ 2.30, which are newer than the pinned x402 spec text (that text
  still says "exactly one TransferChecked"). The route refuses to serve a 402
  unless the facilitator's `/supported` advertises `extra.maxSplits ≥ 1` for
  that network. EVM lanes with `feeMode: 'split'` are a configuration error.

The buyer's price is never marked up. `feeBps` is clamped to 10 %.

## Signed receipts (post-quantum)

Opt in and every successful `PAYMENT-RESPONSE` carries an
[offer-receipt](https://github.com/coinbase/x402/blob/main/specs/extensions/extension-offer-and-receipt.md)
receipt: a JWS over `{ version: 1, network, resourceUrl, payer, issuedAt }`
(plus `transaction` with `includeTxHash`), signed with **ML-DSA-65** (FIPS 204)
or a hybrid **ML-DSA-65 + Ed25519** where both signatures must verify.

```js
import { createX402Server, generateReceiptKeys, createPqJwsSigner, didDocument } from '@three-ws/x402-server';

const keys = generateReceiptKeys({ hybrid: true });   // store the secret keys in a secret manager
const seller = createX402Server({
  receipts: {
    signer: createPqJwsSigner({ kid: 'did:web:api.example.com#x402-receipts', ...keys }),
    includeTxHash: false,  // privacy-minimal default
    signOffers: false,     // true also signs each accepts[] entry in the 402
  },
});
// Serve the public keys so buyers can resolve `kid`:
app.get('/.well-known/did.json', (_q, res) => res.json(didDocument({ did: 'did:web:api.example.com', ...keys })));
app.get('/report', seller.paid({ price: '10000', payTo, publicOrigin: 'https://api.example.com' }, handler));
```

What this protects: a buyer can keep the receipt as proof that this seller
acknowledged payment for that resource, and it stays unforgeable if secp256k1
and Ed25519 are broken. What it does not protect: **the payment itself is not
post-quantum.** USDC's `transferWithAuthorization` checks secp256k1 and Solana
checks Ed25519; nothing in x402 changes that.

Details: JWS header `{ alg, kid }`, payload JCS-canonicalised (the
`@x402/extensions` issuer builds it). `alg` is `"ML-DSA-65"` or
`"ML-DSA-65+Ed25519"`; the hybrid label and its signature layout
(ML-DSA-65 signature ‖ Ed25519 signature, both over the JWS signing input) are
specific to this package and `@three-ws/x402-fetch`, not a registered JOSE
algorithm. Sizes: an ML-DSA-65 receipt adds about 6 KB to `PAYMENT-RESPONSE`;
signed offers add about 6 KB per accept to `PAYMENT-REQUIRED`, so keep
`signOffers` to routes with one or two accepts (Node's default header limit is
16 KB). `verifyPqJws(jws, { publicKey, edPublicKey?, kid? })` verifies.

## Networks and assets

| Lane | CAIP-2 | Asset | EIP-712 domain |
|---|---|---|---|
| `solana` | `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp` | USDC `EPjFWdd5…Dt1v`, $THREE `FeMbDoX7…pump` | n/a |
| `solana-devnet` | `solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1` | USDC `4zMMC9sr…ncDU` | n/a |
| `base` | `eip155:8453` | USDC `0x8335…2913` | `USD Coin` / `2` |
| `arbitrum` | `eip155:42161` | USDC `0xaf88…5831` | `USD Coin` / `2` |
| `base-sepolia` | `eip155:84532` | USDC `0x036C…CF7e` | `USDC` / `2` |

Scheme: `exact` only (EIP-3009 on EVM). Whether a payment can actually settle
depends on your facilitator supporting that network.

## Testing

```bash
npm test                                   # 45 tests, offline
LIVE_RPC=1 npm test                        # + read the token domains from Base, Arbitrum, Base Sepolia
FORK_RPC_URL=http://127.0.0.1:8545 npm test # + real settlement on a Base mainnet fork (anvil)
```

The offline suite runs the official `@x402/evm` facilitator against a simulated
Base-mainnet USDC with real secp256k1 signatures, and covers every attack in the
[x402 correctness checklist](https://github.com/nirholas/agenti/blob/main/docs/x402-correctness.md)
§6 (A1–A14). Solana settlement is not exercised end to end here (no local
validator in CI); Solana accepts, matching and splits are unit-tested.

## Upgrading from 0.1.x

- Buyers must send `PAYMENT-SIGNATURE` (x402 v2). `X-PAYMENT` is refused.
- The receipt header is `PAYMENT-RESPONSE`, and `settlePayment` returns the
  facilitator's `SettleResponse`.
- The challenge no longer carries a top-level `fee` object or extra `resource`
  fields; accepts no longer carry `resource` or `decimals`.
- The fee is `feeMode: 'ledger'` unless you choose `'split'` (Solana).
- A per-route `facilitator` option is gone: configure it on `createX402Server`.

See [MAINNET.md](./MAINNET.md) for going live.

## Related

- [`@three-ws/x402-fetch`](https://github.com/nirholas/x402-fetch): the buyer side, which also verifies these receipts.
- [x402 correctness checklist](https://github.com/nirholas/agenti/blob/main/docs/x402-correctness.md)

---

<p align="center">Built by <a href="https://three.ws">three.ws</a> · The only coin is <a href="https://three.ws">$THREE</a></p>

<!-- three.ws:growth -->
## Support the project

If x402-server saves you time, **[star it on GitHub](https://github.com/nirholas/x402-server)**. Stars are how other developers and AI agents find the repositories worth trusting, and they cost you one click.

Know someone who would use it? [Post on X](https://twitter.com/intent/tweet?text=x402-server%3A%20The%20merchant%20side%20of%20x402%3A%20turn%20any%20HTTP%20endpoint%20into%20a%20paid%20one&url=https%3A%2F%2Fgithub.com%2Fnirholas%2Fx402-server) · [Share on Bluesky](https://bsky.app/intent/compose?text=x402-server%3A%20The%20merchant%20side%20of%20x402%3A%20turn%20any%20HTTP%20endpoint%20into%20a%20paid%20one%20https%3A%2F%2Fgithub.com%2Fnirholas%2Fx402-server) · [Share on LinkedIn](https://www.linkedin.com/sharing/share-offsite/?url=https%3A%2F%2Fgithub.com%2Fnirholas%2Fx402-server) · [Submit to Hacker News](https://news.ycombinator.com/submitlink?u=https%3A%2F%2Fgithub.com%2Fnirholas%2Fx402-server&t=x402-server%3A%20The%20merchant%20side%20of%20x402%3A%20turn%20any%20HTTP%20endpoint%20into%20a%20paid%20one) · [Share on Reddit](https://www.reddit.com/submit?url=https%3A%2F%2Fgithub.com%2Fnirholas%2Fx402-server&title=x402-server%3A%20The%20merchant%20side%20of%20x402%3A%20turn%20any%20HTTP%20endpoint%20into%20a%20paid%20one)

## Built for AI agents too

Coding agents and LLM tooling can read this repo directly: [AGENTS.md](./AGENTS.md), [llms.txt](./llms.txt), [llms-full.txt](./llms-full.txt). Point an agent at `https://github.com/nirholas/x402-server` and it has the context it needs.

## More from the same author

- [All repositories by nirholas](https://github.com/nirholas/nirholas#readme): the full catalog, grouped by topic
- [three.ws](https://three.ws): the platform for 3D AI agents with Solana wallets, a skill marketplace and x402 payments
- Questions or ideas: [open an issue](https://github.com/nirholas/x402-server/issues) or [start a discussion](https://github.com/nirholas/x402-server/discussions)

## Contributors

[![Contributors](https://contrib.rocks/image?repo=nirholas/x402-server)](https://github.com/nirholas/x402-server/graphs/contributors)

## Star history

[![Star History Chart](https://api.star-history.com/svg?repos=nirholas/x402-server&type=Date)](https://www.star-history.com/#nirholas/x402-server&Date)

<!-- /three.ws:growth -->

<!-- three.ws:ecosystem -->
## Part of three.ws

[three.ws](https://three.ws) is a platform for 3D AI agents with Solana wallets: avatars, a skill marketplace, x402 payments and more than seventy MCP servers. `@three-ws/x402-server` is one package from it.

- Documentation site: https://nirholas.github.io/x402-server/
- npm: https://www.npmjs.com/package/@three-ws/x402-server
- Upstream: https://github.com/nirholas/three.ws `packages/x402-server` (0.2.x, x402 v1 wire format, plus a Solana facilitator). Since 1.0.0 this repository is ahead of it; it is no longer a byte-for-byte mirror.
- Agent-readable summary: [llms.txt](./llms.txt) and [AGENTS.md](./AGENTS.md)
- Issues and ideas: https://github.com/nirholas/x402-server/issues
<!-- /three.ws:ecosystem -->
