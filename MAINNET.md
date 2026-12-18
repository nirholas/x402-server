# Going live on mainnet

This is a library: "live" means a seller app that uses it, plus a facilitator
that can settle. Nothing here has been run against mainnet yet. The first real
payment waits for the owner's OK and should be recorded below with its
transaction hash.

## What a seller deployment needs

| Item | Value | Notes |
|---|---|---|
| `PAY_TO_BASE` / `PAY_TO_ARBITRUM` | an EVM address you control | Receives USDC. Needs no ETH: the facilitator pays gas. Not an anvil default account. |
| `PAY_TO_SOLANA` | a Solana address you control | Its USDC associated token account must exist (or the facilitator must sponsor ATA creation). |
| `X402_FACILITATOR_URL` | e.g. `https://facilitator.payai.network` (default) or the owner's own facilitator | Must list the networks you advertise in `/supported`. The owner's Cloudflare facilitator is Arbitrum-only today. |
| `X402_FEE_PAYER_SOLANA` | the facilitator's Solana fee payer | Copy it from the facilitator's `/supported` `extra.feePayer`. Only for Solana lanes. |
| Replay store | Redis or a DB with a unique key | Required when more than one instance serves paid routes. The default is per-process memory. |
| Receipt keys (optional) | ML-DSA-65 (+ Ed25519) secret keys in a secret manager | Publish the public keys at `https://<host>/.well-known/did.json` (`didDocument()`), and set `publicOrigin` on each route. |
| Hosting | any Node 22.20+/24.5+ or fetch runtime | Not chosen. Behind a proxy, set `publicOrigin` so URLs do not come from the `Host` header. |

The seller holds no private key and spends nothing. The facilitator's gas
wallet is the only thing that needs funding, and only if the owner runs their
own facilitator (Base: about 0.002 ETH covers hundreds of `transferWithAuthorization`
settlements; Solana: about 0.05 SOL for fees and occasional ATA rent).

## Platform fee

`feeMode: 'ledger'` moves nothing to `feeTo`; reconcile from `onSettled`.
`feeMode: 'split'` (Solana) needs a facilitator that advertises `maxSplits`;
check `GET $X402_FACILITATOR_URL/supported` first. PayAI's support for splits is
unverified.

## First real payment test (after the owner's OK)

1. Run a seller on a reachable host with `PAY_TO_BASE` set and price `10000` ($0.01):
   `PAY_TO_BASE=0x… node examples/express-metered-api.mjs`
2. Pay it from a buyer wallet holding about $0.05 of Base USDC and no ETH:
   ```js
   import { withX402 } from '@three-ws/x402-fetch';
   const pay = withX402(process.env.BUYER_KEY, { maxPaymentUsd: 0.01 });
   const r = await pay('https://<host>/v1/embed', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"text":"hi"}' });
   console.log(r.status, r.headers.get('payment-response'));
   ```
3. Check the hash from `PAYMENT-RESPONSE` on basescan and that `PAY_TO_BASE` received 0.01 USDC.
4. Replay the same `PAYMENT-SIGNATURE` by hand: expect 402 `duplicate_payment`.

Before step 1, run `FORK_RPC_URL=<anvil Base fork> npm test` and `LIVE_RPC=1 npm test`.

## Record

| Date | Network | Tx | Notes |
|---|---|---|---|
| | | | |
