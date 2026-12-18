// Type definitions for @three-ws/x402-server 1.x (x402 v2 only).

import type { x402ResourceServer, FacilitatorClient } from '@x402/core/server';
import type { PaymentPayload, PaymentRequired, PaymentRequirements, SettleResponse } from '@x402/core/types';

export declare class ThreeWsError extends Error {
	name: string;
	code: string;
	status: number | null;
	detail?: string;
	retryAfter?: number;
	body: unknown;
}
export declare class PaymentRequiredError extends ThreeWsError {
	accepts: unknown | null;
}

export declare const X402_VERSION: 2;
export declare const DEFAULT_FACILITATOR_URL: string;
export declare const MAX_FEE_BPS: 1000;
export declare const MAX_PAYMENT_HEADER_BYTES: number;
export declare const NETWORK_SOLANA_MAINNET: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';
export declare const NETWORK_SOLANA_DEVNET: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1';
export declare const NETWORK_BASE_MAINNET: 'eip155:8453';
export declare const NETWORK_BASE_SEPOLIA: 'eip155:84532';
export declare const NETWORK_ARBITRUM_MAINNET: 'eip155:42161';

export type Lane = 'solana' | 'solana-devnet' | 'base' | 'arbitrum' | 'base-sepolia';

/** Pay-to address per lane (lane name or CAIP-2 id). */
export type PayTo = Partial<Record<Lane | string, string>>;

/** A custom EVM token must name its EIP-712 domain. */
export interface EvmAsset { address: string; name: string; version: string }
export type AssetOption = 'usdc' | 'three' | string | Partial<Record<Lane | string, string | EvmAsset>>;

export interface FeeSplit { price: string; net: string; fee: string; bps: number; recipient: string }
export interface FeeRecord extends FeeSplit { mode: 'ledger' | 'split' }

export interface ChallengeOptions {
	price: string | number | bigint;
	payTo: PayTo;
	asset?: AssetOption;
	network?: Lane | string | Array<Lane | string>;
	feePayer?: string;
	acceptThree?: boolean;
	threeAmount?: string;
	maxTimeoutSeconds?: number;
	resourceUrl?: string;
	description?: string;
	mimeType?: string;
	error?: string;
	extensions?: Record<string, unknown>;
	accepts?: PaymentRequirements[];
	fee?: { mode: 'ledger' | 'split'; bps: number; to: string };
}

export interface Payment {
	payer: string | null;
	network: string;
	amount: string;
	asset: string;
	accept: PaymentRequirements;
	fee?: FeeRecord;
}

export type Verified =
	| { ok: true; payer: string | null; network: string; amount: string; accept: PaymentRequirements; paymentPayload: PaymentPayload; requirement: PaymentRequirements; raw: unknown }
	| { ok: false; status: number; code: string; reason: string };

export interface ReplayStore {
	reserve(key: string, ttlMs: number): boolean | Promise<boolean>;
	release(key: string): void | Promise<void>;
}

export interface JwsSigner {
	kid: string;
	format: 'jws';
	algorithm: string;
	sign(signingInput: Uint8Array): Promise<string>;
}

export interface ReceiptOptions {
	signer: JwsSigner;
	includeTxHash?: boolean;
	signOffers?: boolean;
	offerValiditySeconds?: number;
}

export interface ServerOptions {
	facilitator?: string;
	facilitatorClient?: FacilitatorClient;
	apiKey?: string;
	facilitatorTimeoutMs?: number;
	replayStore?: ReplayStore;
	receipts?: ReceiptOptions;
	now?: () => number;
}

export interface PaidOptions extends Omit<ChallengeOptions, 'accepts' | 'fee' | 'resourceUrl' | 'error'> {
	feeBps?: number;
	feeTo?: string;
	/** "ledger" (default): payTo gets 100%, the fee is a record. "split": Solana only, on-chain via extra.splits. */
	feeMode?: 'ledger' | 'split';
	/** Fixed resource URL for the challenge and receipts. */
	resourceUrl?: string;
	/** Trusted origin; the request path is appended. Required (or resourceUrl) when receipts are on. */
	publicOrigin?: string;
	streaming?: boolean;
	onSettled?: (settle: SettleResponse & { fee?: FeeRecord }) => void | Promise<void>;
	adapter?: Adapter;
}

export interface Adapter { read(...args: any[]): unknown; [k: string]: unknown }

export interface X402Server {
	buildChallenge(opts: ChallengeOptions): PaymentRequired;
	buildChallengeAsync(opts: ChallengeOptions): Promise<PaymentRequired>;
	verifyPayment(args: { paymentHeader: string; requirements: PaymentRequirements[] | PaymentRequired }): Promise<Verified>;
	settlePayment(args: { verified: Extract<Verified, { ok: true }>; resourceUrl?: string }): Promise<SettleResponse>;
	paid<H extends (...args: any[]) => unknown>(opts: PaidOptions, handler: H): (...args: any[]) => Promise<unknown>;
	resourceServer: x402ResourceServer;
	replayStore: ReplayStore;
}

export declare function createX402Server(options?: ServerOptions): X402Server;
export declare function buildChallenge(opts: ChallengeOptions): PaymentRequired;
export declare function verifyPayment(args: { paymentHeader: string; requirements: PaymentRequirements[] | PaymentRequired }): Promise<Verified>;
export declare function settlePayment(args: { verified: Extract<Verified, { ok: true }>; resourceUrl?: string }): Promise<SettleResponse>;
export declare function paid(opts: PaidOptions, handler: (...args: any[]) => unknown): (...args: any[]) => Promise<unknown>;
export declare function feeSplit(priceAtomics: bigint | number | string, bps: number, recipient: string): FeeSplit | null;
export declare function resolveFeePayer(feePayer?: string): string | null;
export declare function decodePaymentSignature(header: string | null | undefined):
	| { ok: true; paymentPayload: PaymentPayload }
	| { ok: false; status: number; code: string; reason: string };
export declare function createMemoryReplayStore(opts?: { now?: () => number; maxEntries?: number }): ReplayStore & { readonly size: number };
export declare function replayKey(paymentPayload: PaymentPayload): string;

export declare const nodeAdapter: Adapter;
export declare const fetchAdapter: Adapter;

// Post-quantum receipts
export declare const ALG_ML_DSA_65: 'ML-DSA-65';
export declare const ALG_HYBRID: 'ML-DSA-65+Ed25519';
export interface ReceiptKeys { alg: string; publicKey: Uint8Array; secretKey: Uint8Array; edPublicKey?: Uint8Array; edSecretKey?: Uint8Array }
export declare function generateReceiptKeys(opts?: { hybrid?: boolean; seed?: Uint8Array }): ReceiptKeys;
export declare function createPqJwsSigner(keys: { kid: string; secretKey: Uint8Array; edSecretKey?: Uint8Array }): JwsSigner;
export declare function verifyPqJws(
	jws: string,
	keys: { publicKey: Uint8Array; edPublicKey?: Uint8Array; kid?: string },
	opts?: { allowedAlgs?: string[] },
): { header: { alg: string; kid: string }; payload: Record<string, unknown> };
export declare function didDocument(opts: { did: string; fragment?: string; publicKey: Uint8Array; edPublicKey?: Uint8Array }): Record<string, unknown>;
