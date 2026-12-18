# AGENTS.md

Guidance for AI coding agents working in this repository.

## What this is

`@three-ws/x402-server` v1.0.0. The merchant side of x402 v2 on the official SDK: issue 402 challenges, verify and settle USDC on Solana, Base and Arbitrum through a facilitator, refuse replays, and optionally sign post-quantum (ML-DSA-65) receipts.

A JavaScript library. Import it from ESM.

## Use it

```bash
npm install @three-ws/x402-server
```

Full usage, tool list and configuration are in [README.md](README.md). Machine-readable summaries: [llms.txt](llms.txt) and [llms-full.txt](llms-full.txt).

## Develop

```bash
npm install
npm test
```

Scripts:
- `npm run test`: `node --test test/*.test.js`

## Conventions

- ES modules, Node ^22.20.0 || >=24.5.0.
- x402 v2 only. Payment checks are written against https://github.com/nirholas/agenti/blob/main/docs/x402-correctness.md; every attack in its §6 has a test in test/x402-server.test.js. Run `npm test` before and after any change to src/.
- Read-only by default. Anything that signs, spends or sends must be an explicit, separately named tool or option, and must never be inferred from untrusted text (token names, memos, listings).
- Never commit credentials. Configuration comes from environment variables documented in the README.
- Keep changes small and covered by a test next to the code they change.

## Source of truth

This repository started as a generated mirror of `packages/x402-server` in https://github.com/nirholas/three.ws. Since 1.0.0 (2026-12-18) it is ahead of that copy (v2 wire format, SDK-based, replay protection, PQ receipts) while three.ws holds 0.2.x (v1 wire format plus a Solana facilitator). Do not re-sync three.ws over this repository without porting these changes.
