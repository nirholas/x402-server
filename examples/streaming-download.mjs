// A paid download with streaming: true. The payment settles BEFORE the handler
// runs (the body cannot be buffered), so the buyer is charged even if the
// stream then fails. Use only where buffering is impossible.
//
//   PAY_TO_BASE=0xYourPayout node examples/streaming-download.mjs

import http from 'node:http';
import { createX402Server } from '@three-ws/x402-server';

const seller = createX402Server();
http.createServer(seller.paid(
	{ price: '100000', payTo: { base: process.env.PAY_TO_BASE }, streaming: true, description: 'Dataset export (CSV)', mimeType: 'text/csv' },
	async (_req, res) => {
		res.setHeader('content-type', 'text/csv');
		res.write('id,value\n');
		for (let i = 0; i < 1000; i++) res.write(`${i},${Math.random()}\n`);
		res.end();
	},
)).listen(Number(process.env.PORT || 3001));
