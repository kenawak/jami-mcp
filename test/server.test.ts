import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { describe, expect, it } from 'vitest';
import { parseCli } from '../src/config.js';
import { DocsIndex, VERSION } from '../src/server.js';
import { connect, LIVE_TOKEN, mockFetch, TEST_TOKEN } from './helpers.js';

const API = 'https://jami.bio/api/jamidev';
const SESSION = '6710c2e8b1a2f0012ab34cd9';

describe('tool registry', () => {
	it('registers every tool with annotations, and gates writes', async () => {
		const names = async (cfg: Parameters<typeof connect>[0]) =>
			(await (await connect(cfg)).client.listTools()).tools.map((t) => t.name).sort();

		const all = await names({ withdrawals: true });
		expect(all).toEqual([
			'jami_cancel_subscription',
			'jami_create_checkout',
			'jami_create_product',
			'jami_create_subscription_link',
			'jami_create_test_webhook',
			'jami_create_withdrawal',
			'jami_get_balance',
			'jami_get_checkout_status',
			'jami_get_product',
			'jami_get_subscription',
			'jami_get_withdrawal',
			'jami_list_orders',
			'jami_list_products',
			'jami_list_subscriptions',
			'jami_list_withdrawals',
			'jami_quote_withdrawal',
			'jami_read_doc',
			'jami_resume_subscription',
			'jami_search_docs',
			'jami_simulate_subscription_renewal',
			'jami_update_product',
			'jami_verify_webhook',
			'jami_wait_for_checkout'
		]);
		expect(await names({})).not.toContain('jami_create_withdrawal');
		const readOnly = await names({ readOnly: true, withdrawals: true });
		expect(readOnly).not.toContain('jami_create_checkout');
		expect(readOnly).not.toContain('jami_create_withdrawal');
		expect(readOnly).not.toContain('jami_create_product');
		expect(readOnly).toContain('jami_list_products');
		for (const write of [
			'jami_create_subscription_link',
			'jami_cancel_subscription',
			'jami_resume_subscription',
			'jami_simulate_subscription_renewal'
		]) {
			expect(readOnly).not.toContain(write);
		}
		expect(readOnly).toContain('jami_list_subscriptions');
		expect(readOnly).toContain('jami_get_subscription');

		const { tools } = await (await connect({ withdrawals: true })).client.listTools();
		for (const t of tools) {
			expect(t.annotations, t.name).toBeDefined();
			expect(t.description!.length, t.name).toBeGreaterThan(80);
		}
		expect(tools.find((t) => t.name === 'jami_create_withdrawal')!.annotations!.destructiveHint).toBe(true);
		expect(tools.find((t) => t.name === 'jami_cancel_subscription')!.annotations!.destructiveHint).toBe(true);
		expect(tools.find((t) => t.name === 'jami_resume_subscription')!.annotations).toMatchObject({
			readOnlyHint: false,
			idempotentHint: true
		});
		for (const t of tools.filter((t) => t.name.includes('subscription'))) {
			expect(t.description, t.name).toMatch(/Args:/);
			expect(t.description, t.name).toMatch(/Returns/);
		}
	});

	it('keeps VERSION in sync with package.json', () => {
		const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
		const registry = JSON.parse(readFileSync('server.json', 'utf8'));
		expect(VERSION).toBe(pkg.version);
		expect(registry.version).toBe(pkg.version);
		expect(registry.packages[0].version).toBe(pkg.version);
		expect(registry.name).toBe(pkg.mcpName);
	});

	it('states the mode in server instructions', async () => {
		const { client } = await connect({ token: LIVE_TOKEN });
		expect(client.getInstructions()).toMatch(/PRODUCTION/);
	});
});

describe('auth', () => {
	it('explains how to add a token instead of failing opaquely', async () => {
		const { call, text } = await connect();
		const r = await call('jami_get_balance');
		expect(r.isError).toBe(true);
		expect(text(r)).toMatch(/JAMI_TOKEN/);
		expect(text(r)).toMatch(/Developer → API Tokens/);
	});

	it('flags a malformed token', async () => {
		const { call, text } = await connect({ token: 'sk_nope' });
		expect(text(await call('jami_list_orders'))).toMatch(/isn't a valid JamiDev token/);
	});

	it('tells the agent a missing scope needs a new token, not a retry', async () => {
		const { call, text } = await connect({ token: TEST_TOKEN }, () => ({
			status: 403,
			body: {
				message:
					"This API key can't change products. Create a key with the products:write scope in Developer > API keys, and keep it on your server, never in a website or app."
			}
		}));
		const out = text(await call('jami_update_product', { product_id: 'p_AbC123', title: 'New title' }));
		expect(out).toMatch(/Forbidden \(403\)/);
		expect(out).toMatch(/products:write/);
		expect(out).toMatch(/Can manage products and subscriptions/);
		expect(out).toMatch(/Do not retry/);
	});

	it('surfaces the environment-mismatch hint on 401', async () => {
		const { call, text } = await connect({ token: TEST_TOKEN }, () => ({
			status: 401,
			body: { error: 'This sandbox token cannot be used while the organization is in production — create a new token' }
		}));
		const r = await call('jami_get_balance');
		expect(r.isError).toBe(true);
		expect(text(r)).toMatch(/other environment/);
		expect(text(r)).toMatch(/req_test/);
	});
});

describe('checkout', () => {
	it('creates a direct checkout and maps snake_case args onto the SDK', async () => {
		const { call, calls, text } = await connect({ token: TEST_TOKEN }, (c) =>
			c.url === `${API}/checkout` ? { body: { sessionId: SESSION, checkoutUrl: null, mode: 'direct' } } : undefined
		);
		const r = await call('jami_create_checkout', {
			product_id: 'p_AbC123',
			customer_email: 'buyer@example.com',
			customer_phone: '251900000001',
			gateway: 'telebirr'
		});
		expect(r.isError).toBeFalsy();
		expect(r.structuredContent).toEqual({ session_id: SESSION, kind: 'direct', checkout_url: null, order_id: null });
		expect(text(r)).toMatch(/jami_wait_for_checkout/);
		expect(calls[0]!.body).toEqual({
			productId: 'p_AbC123',
			customer: { email: 'buyer@example.com', phone: '251900000001' },
			gateway: 'telebirr'
		});
		expect(calls[0]!.headers.authorization).toBe(`Bearer ${TEST_TOKEN}`);
	});

	it('charges a custom amount with no product', async () => {
		const { call, calls } = await connect({ token: TEST_TOKEN }, () => ({
			body: { sessionId: SESSION, checkoutUrl: 'https://jami.bio/jamidev/simulate/x', mode: 'redirect' }
		}));
		const r = await call('jami_create_checkout', {
			amount_minor: 123700,
			description: 'Order #1042',
			metadata: { orderId: '1042' },
			customer_email: 'buyer@example.com',
			customer_phone: '251900000001',
			gateway: 'telebirr'
		});
		expect(r.isError).toBeFalsy();
		expect(calls[0]!.body).toEqual({
			amount: 123700,
			description: 'Order #1042',
			metadata: { orderId: '1042' },
			customer: { email: 'buyer@example.com', phone: '251900000001' },
			gateway: 'telebirr'
		});
	});

	it('explains what a custom-amount checkout is missing', async () => {
		const { call, calls, text } = await connect({ token: TEST_TOKEN });
		const r = await call('jami_create_checkout', { amount_minor: 50, customer_email: 'a@b.co' });
		expect(r.isError).toBe(true);
		expect(text(r)).toMatch(/at least 100/);
		expect(text(r)).toMatch(/description is required/);
		expect(calls).toHaveLength(0);
	});

	it('handles free products', async () => {
		const { call } = await connect({ token: TEST_TOKEN }, () => ({ body: { sessionId: SESSION, orderId: 'ord_1' } }));
		const r = await call('jami_create_checkout', { product_id: 'p_free', customer_email: 'a@b.co' });
		expect(r.structuredContent).toMatchObject({ kind: 'free', order_id: 'ord_1' });
	});

	it('rejects a bad product id before calling the API', async () => {
		const { call, calls } = await connect({ token: TEST_TOKEN });
		const r = await call('jami_create_checkout', { product_id: 'shoes', customer_email: 'a@b.co' });
		expect(r.isError).toBe(true);
		expect(calls).toHaveLength(0);
	});

	it('explains a failed session with next steps', async () => {
		const { call, text } = await connect({ token: TEST_TOKEN }, () => ({
			body: {
				sessionId: SESSION,
				status: 'expired',
				expiresAt: '2026-10-16T10:00:00.000Z',
				amount: 15000,
				currency: 'ETB',
				orderId: null,
				orderStatus: null,
				failure: { code: 'payment_rejected', message: 'Rejected within seconds.' }
			}
		}));
		const r = await call('jami_get_checkout_status', { session_id: SESSION });
		expect(r.structuredContent).toMatchObject({ status: 'expired', amount: '150.00 ETB', failure: { code: 'payment_rejected' } });
		expect(text(r)).toMatch(/another gateway/);
	});

	it('waits until the session completes', async () => {
		let polls = 0;
		const { call } = await connect({ token: TEST_TOKEN }, () => {
			polls++;
			const done = polls >= 2;
			return {
				body: {
					sessionId: SESSION,
					status: done ? 'completed' : 'open',
					expiresAt: '2026-10-16T10:00:00.000Z',
					amount: 15000,
					currency: 'ETB',
					orderId: done ? 'ord_9' : null,
					orderStatus: done ? 'paid' : null
				}
			};
		});
		const r = await call('jami_wait_for_checkout', { session_id: SESSION, interval_seconds: 2, timeout_seconds: 10 });
		expect(polls).toBe(2);
		expect(r.structuredContent).toMatchObject({ status: 'completed', order_id: 'ord_9' });
	}, 10_000);

	it('stops at maxWaitSeconds and says to call again (HTTP sets 50)', async () => {
		let polls = 0;
		const { client, call, text } = await connect({ token: TEST_TOKEN, maxWaitSeconds: 5 }, () => {
			polls++;
			return {
				body: {
					sessionId: SESSION,
					status: 'open',
					expiresAt: '2026-10-16T10:00:00.000Z',
					amount: 15000,
					currency: 'ETB',
					orderId: null,
					orderStatus: null
				}
			};
		});
		const tool = (await client.listTools()).tools.find((t) => t.name === 'jami_wait_for_checkout')!;
		expect(tool.description).toMatch(/waits at most 5s per call/);

		const started = Date.now();
		const r = await call('jami_wait_for_checkout', { session_id: SESSION, interval_seconds: 2, timeout_seconds: 300 });
		expect(Date.now() - started).toBeLessThan(6_000);
		expect(polls).toBe(3);
		expect(r.structuredContent).toMatchObject({ status: 'open' });
		expect(text(r)).toMatch(/call `jami_wait_for_checkout` again/);
	}, 10_000);
});

describe('products and payment links', () => {
	const raw = {
		_id: '6710c2e8b1a2f0012ab34c01',
		checkoutToken: 'p_AbC123',
		title: 'Calligraphy Course',
		status: 'published',
		pricingModel: 'fixed'
	};

	it('creates a product and hands back its page and token', async () => {
		const { call, calls, text } = await connect({ token: TEST_TOKEN }, () => ({
			status: 201,
			body: { product: raw, price: { amount: 250000 }, url: 'https://jami.bio/jamidev/p_AbC123' }
		}));
		const r = await call('jami_create_product', { title: 'Calligraphy Course', pricing_model: 'fixed', amount_minor: 250000 });
		expect(r.structuredContent).toMatchObject({ token: 'p_AbC123', url: 'https://jami.bio/jamidev/p_AbC123', price: '2,500.00 ETB' });
		expect(calls[0]!.body).toMatchObject({ status: 'published', pricingModel: 'fixed', price: { amount: 250000 } });
		expect(text(r)).toMatch(/jami\.bio\/jamidev\/p_AbC123/);
	});

	it('asks for the price a pricing model needs', async () => {
		const { call, calls } = await connect({ token: TEST_TOKEN });
		const r = await call('jami_create_product', { title: 'X', pricing_model: 'pwyw' });
		expect(r.isError).toBe(true);
		expect(calls).toHaveLength(0);
	});

	it('returns a payment link when no gateway is given', async () => {
		const link = 'https://jami.bio/jamidev/pay/cs_abcdefghijklmnopqrstuvwx';
		const { call, calls, text } = await connect({ token: TEST_TOKEN }, () => ({
			body: { sessionId: SESSION, checkoutUrl: link, mode: 'redirect' }
		}));
		const r = await call('jami_create_checkout', { product_id: 'p_AbC123' });
		expect(r.structuredContent).toMatchObject({ kind: 'redirect', checkout_url: link });
		expect(calls[0]!.body).toEqual({ productId: 'p_AbC123' });
		expect(text(r)).toMatch(/Payment link ready/);
	});

	it('requires the buyer for a direct push', async () => {
		const { call, calls, text } = await connect({ token: TEST_TOKEN });
		const r = await call('jami_create_checkout', { amount_minor: 5000, description: 'Tip', gateway: 'telebirr' });
		expect(r.isError).toBe(true);
		expect(text(r)).toMatch(/Omit gateway to get a payment link/);
		expect(calls).toHaveLength(0);
	});
});

describe('subscriptions', () => {
	const SUB = 'sub_9f2kQ';
	const rawSub = {
		id: SUB,
		status: 'active',
		productId: '6710c2e8b1a2f0012ab34c01',
		productTitle: 'Pro plan',
		customerId: '6710c2e8b1a2f0012ab34c99',
		customerEmail: 'a@b.co',
		customerExternalId: 'user_42',
		amount: 10000,
		currency: 'ETB',
		interval: 'month',
		intervalCount: 1,
		currentPeriodStart: '2026-10-23T09:00:00.000Z',
		currentPeriodEnd: '2026-11-23T09:00:00.000Z',
		nextChargeAt: '2026-11-23T09:00:00.000Z',
		cancelAtPeriodEnd: false,
		canceledAt: null,
		endedAt: null,
		cancellationReason: null,
		failedAttempts: 0,
		lastFailure: null,
		metadata: {},
		livemode: false,
		createdAt: '2026-10-23T09:00:00.000Z'
	};
	const rawCharge = {
		id: '6710c2e8b1a2f0012ab34d01',
		sequence: 1,
		billingReason: 'subscription_create',
		status: 'succeeded',
		amount: 10000,
		currency: 'ETB',
		periodStart: '2026-10-23T09:00:00.000Z',
		periodEnd: '2026-11-23T09:00:00.000Z',
		attempts: 1,
		failure: null,
		orderId: '6710c2e8b1a2f0012ab34e01',
		paidAt: '2026-10-23T09:00:01.000Z',
		createdAt: '2026-10-23T09:00:00.000Z'
	};

	it('creates a recurring product', async () => {
		const { call, calls, text } = await connect({ token: TEST_TOKEN }, () => ({
			status: 201,
			body: {
				product: {
					_id: '6710c2e8b1a2f0012ab34c01',
					checkoutToken: 'p_Pro',
					title: 'Pro plan',
					status: 'published',
					pricingModel: 'fixed',
					productType: 'recurring',
					billingInterval: 'month',
					intervalCount: 3
				},
				price: { amount: 10000 },
				url: 'https://jami.bio/jamidev/p_Pro'
			}
		}));
		const r = await call('jami_create_product', {
			title: 'Pro plan',
			pricing_model: 'fixed',
			amount_minor: 10000,
			product_type: 'recurring',
			billing_interval: 'month',
			interval_count: 3
		});
		expect(r.isError).toBeFalsy();
		expect(calls[0]!.body).toEqual({
			status: 'published',
			title: 'Pro plan',
			productType: 'recurring',
			pricingModel: 'fixed',
			price: { amount: 10000 },
			billingInterval: 'month',
			intervalCount: 3
		});
		expect(r.structuredContent).toMatchObject({
			product_type: 'recurring',
			billing_interval: 'month',
			interval_count: 3,
			price: '100.00 ETB every 3 months'
		});
		expect(text(r)).toMatch(/jami_create_subscription_link/);
	});

	it('checks recurring product rules before calling the API', async () => {
		const { call, calls } = await connect({ token: TEST_TOKEN });
		const base = { title: 'Pro', pricing_model: 'fixed', amount_minor: 10000 };
		for (const args of [
			{ ...base, product_type: 'recurring' },
			{ ...base, product_type: 'recurring', billing_interval: 'year', interval_count: 2 },
			{ ...base, product_type: 'recurring', billing_interval: 'week', amount_minor: 50 },
			{ title: 'Tips', pricing_model: 'pwyw', minimum_amount_minor: 100, product_type: 'recurring', billing_interval: 'month' },
			{ ...base, billing_interval: 'month' }
		]) {
			expect((await call('jami_create_product', args)).isError, JSON.stringify(args)).toBe(true);
		}
		expect(calls).toHaveLength(0);
	});

	it('creates a subscribe link and says nothing is charged yet', async () => {
		const link = { id: 'sc_abc', url: 'https://jami.bio/jamidev/subscribe/sc_abc', expiresAt: '2026-10-24T09:00:00.000Z', livemode: false };
		const { call, calls, text } = await connect({ token: TEST_TOKEN }, (c) =>
			c.url === `${API}/subscriptions/checkout` ? { status: 201, body: link } : undefined
		);
		const r = await call('jami_create_subscription_link', {
			product_id: 'p_Pro',
			customer_email: 'a@b.co',
			customer_external_id: 'user_42',
			success_url: 'https://app.example/billing',
			metadata: { plan: 'pro' }
		});
		expect(r.isError).toBeFalsy();
		expect(calls[0]).toMatchObject({
			method: 'POST',
			body: {
				productId: 'p_Pro',
				customer: { email: 'a@b.co', externalId: 'user_42' },
				successUrl: 'https://app.example/billing',
				metadata: { plan: 'pro' }
			}
		});
		expect(r.structuredContent).toEqual({ checkout_id: 'sc_abc', url: link.url, expires_at: link.expiresAt, livemode: false });
		expect(text(r)).toMatch(/wallet PIN/);
	});

	it('explains a 409 product_unavailable', async () => {
		const { call, text } = await connect({ token: TEST_TOKEN }, () => ({
			status: 409,
			body: { error: 'Product is not published', code: 'product_unavailable' }
		}));
		const r = await call('jami_create_subscription_link', { product_id: 'p_Draft' });
		expect(r.isError).toBe(true);
		expect(text(r)).toMatch(/409 product_unavailable/);
		expect(text(r)).toMatch(/published recurring product/);
	});

	it('lists with filters and paginates', async () => {
		const { call, calls, text } = await connect({ token: TEST_TOKEN }, () => ({
			body: { items: [rawSub], total: 21, page: 1, limit: 20 }
		}));
		const r = await call('jami_list_subscriptions', { status: 'active', product_id: 'p_Pro', customer_external_id: 'user_42' });
		expect(calls[0]!.url).toBe(`${API}/subscriptions?status=active&productId=p_Pro&customerExternalId=user_42&page=1&limit=20`);
		expect(r.structuredContent).toMatchObject({
			total: 21,
			has_more: true,
			next_page: 2,
			subscriptions: [{ subscription_id: SUB, amount: '100.00 ETB', cadence: 'monthly', customer_external_id: 'user_42' }]
		});
		expect(text(r)).toMatch(/\| `sub_9f2kQ` \| active \| Pro plan \| 100.00 ETB monthly/);
	});

	it('gets a subscription with its charges', async () => {
		const { call, calls } = await connect({ token: TEST_TOKEN }, () => ({
			body: { subscription: rawSub, charges: [rawCharge] }
		}));
		const r = await call('jami_get_subscription', { subscription_id: SUB });
		expect(calls[0]!.url).toBe(`${API}/subscriptions/${SUB}`);
		expect(r.structuredContent).toMatchObject({
			subscription: { subscription_id: SUB, status: 'active' },
			charges: [{ charge_id: rawCharge.id, sequence: 1, status: 'succeeded', order_id: rawCharge.orderId }]
		});
	});

	it('rejects a malformed subscription id before calling the API', async () => {
		const { call, calls } = await connect({ token: TEST_TOKEN });
		expect((await call('jami_get_subscription', { subscription_id: 'nope' })).isError).toBe(true);
		expect(calls).toHaveLength(0);
	});

	it('cancels at period end by default', async () => {
		const { call, calls, text } = await connect({ token: TEST_TOKEN }, () => ({
			body: { subscription: { ...rawSub, cancelAtPeriodEnd: true, nextChargeAt: null } }
		}));
		const r = await call('jami_cancel_subscription', { subscription_id: SUB, confirm: true });
		expect(calls[0]).toMatchObject({ method: 'POST', url: `${API}/subscriptions/${SUB}/cancel`, body: { atPeriodEnd: true } });
		expect(r.structuredContent).toMatchObject({ cancel_at_period_end: true, next_charge_at: null });
		expect(text(r)).toMatch(/set to end/);
	});

	it('cancels immediately when asked', async () => {
		const { call, calls } = await connect({ token: TEST_TOKEN }, () => ({
			body: { subscription: { ...rawSub, status: 'canceled', cancellationReason: 'merchant', endedAt: '2026-10-23T10:00:00.000Z' } }
		}));
		const r = await call('jami_cancel_subscription', { subscription_id: SUB, at_period_end: false, confirm: true });
		expect(calls[0]!.body).toEqual({ atPeriodEnd: false });
		expect(r.structuredContent).toMatchObject({ status: 'canceled', cancellation_reason: 'merchant' });
	});

	it('waits for confirm: true when the client cannot show a prompt (always over HTTP)', async () => {
		const { call, calls, text } = await connect({ token: TEST_TOKEN }, () => ({ body: { subscription: rawSub } }));
		const r = await call('jami_cancel_subscription', { subscription_id: SUB });
		expect(r.isError).toBe(true);
		expect(text(r)).toMatch(/Cancel subscription sub_9f2kQ at the end of the current period\?/);
		expect(text(r)).toMatch(/call jami_cancel_subscription again with the same arguments plus confirm: true/);
		expect(calls).toHaveLength(0);
	});

	it('asks the user to confirm a cancel when the client supports elicitation', async () => {
		const { client, call, calls } = await connect({ token: LIVE_TOKEN }, () => ({ body: { subscription: rawSub } }), {
			capabilities: { elicitation: {} }
		});
		let asked = '';
		client.setRequestHandler(ElicitRequestSchema, async (req) => {
			asked = req.params.message;
			return { action: 'decline' };
		});
		const r = await call('jami_cancel_subscription', { subscription_id: SUB });
		expect(asked).toMatch(/Cancel subscription sub_9f2kQ at the end of the current period/);
		expect(r.isError).toBe(true);
		expect(calls).toHaveLength(0);
	});

	it('cancels after the user confirms', async () => {
		const { client, call, calls } = await connect({ token: LIVE_TOKEN }, () => ({ body: { subscription: rawSub } }), {
			capabilities: { elicitation: {} }
		});
		client.setRequestHandler(ElicitRequestSchema, async () => ({ action: 'accept', content: { confirm: true } }));
		const r = await call('jami_cancel_subscription', { subscription_id: SUB });
		expect(r.isError).toBeFalsy();
		expect(calls).toHaveLength(1);
	});

	it("doesn't let confirm: true skip the client's prompt", async () => {
		const { client, call, calls } = await connect({ token: LIVE_TOKEN }, () => ({ body: { subscription: rawSub } }), {
			capabilities: { elicitation: {} }
		});
		let asked = false;
		client.setRequestHandler(ElicitRequestSchema, async () => {
			asked = true;
			return { action: 'decline' };
		});
		const r = await call('jami_cancel_subscription', { subscription_id: SUB, confirm: true });
		expect(asked).toBe(true);
		expect(r.isError).toBe(true);
		expect(calls).toHaveLength(0);
	});

	it('resumes a scheduled cancel', async () => {
		const { call, calls, text } = await connect({ token: TEST_TOKEN }, () => ({ body: { subscription: rawSub } }));
		const r = await call('jami_resume_subscription', { subscription_id: SUB });
		expect(calls[0]).toMatchObject({ method: 'POST', url: `${API}/subscriptions/${SUB}/resume` });
		expect(r.structuredContent).toMatchObject({ subscription_id: SUB, cancel_at_period_end: false });
		expect(text(r)).toMatch(/Next charge/);
	});

	it('explains why a customer cancel cannot be resumed', async () => {
		const { call, text } = await connect({ token: TEST_TOKEN }, () => ({
			status: 409,
			body: { error: 'The customer canceled this subscription', code: 'not_allowed' }
		}));
		const r = await call('jami_resume_subscription', { subscription_id: SUB });
		expect(r.isError).toBe(true);
		expect(text(r)).toMatch(/409 not_allowed/);
		expect(text(r)).toMatch(/customer canceled/);
	});

	it('simulates a renewal in sandbox', async () => {
		const { call, calls, text } = await connect({ token: TEST_TOKEN }, () => ({
			body: { result: 'retry_scheduled', subscription: { ...rawSub, status: 'past_due', failedAttempts: 1 } }
		}));
		const r = await call('jami_simulate_subscription_renewal', { subscription_id: SUB, outcome: 'failure' });
		expect(calls[0]).toMatchObject({ method: 'POST', url: `${API}/subscriptions/${SUB}/simulate-renewal`, body: { outcome: 'failure' } });
		expect(r.structuredContent).toMatchObject({ result: 'retry_scheduled', subscription: { status: 'past_due', failed_attempts: 1 } });
		expect(text(r)).toMatch(/retry_scheduled/);
	});

	it('refuses to simulate with a live token, without calling the API', async () => {
		const { call, calls, text } = await connect({ token: LIVE_TOKEN });
		const r = await call('jami_simulate_subscription_renewal', { subscription_id: SUB });
		expect(r.isError).toBe(true);
		expect(text(r)).toMatch(/sandbox/);
		expect(calls).toHaveLength(0);
	});

	it('mentions the PIN approval model in the instructions and reference', async () => {
		const { client } = await connect({ token: TEST_TOKEN });
		expect(client.getInstructions()).toMatch(/never start charging a wallet on its own/);
		const ref = await client.readResource({ uri: 'jami://reference' });
		const md = (ref.contents[0] as { text: string }).text;
		expect(md).toMatch(/## Subscriptions/);
		expect(md).toMatch(/subscription\.payment_failed/);
	});
});

describe('orders', () => {
	it('paginates and flattens populated refs', async () => {
		const { call, calls, text } = await connect({ token: TEST_TOKEN }, () => ({
			body: {
				items: [
					{
						_id: 'o1',
						status: 'paid',
						amount: 250000,
						currency: 'ETB',
						productId: { _id: 'p1', title: 'Leather Bag' },
						customerId: { _id: 'c1', email: 'abebe@example.com' },
						paidAt: '2026-10-01T08:00:00.000Z'
					}
				],
				total: 41,
				page: 2,
				limit: 20
			}
		}));
		const r = await call('jami_list_orders', { status: 'paid', page: 2 });
		expect(calls[0]!.url).toBe(`${API}/orders?page=2&limit=20&status=paid`);
		expect(r.structuredContent).toMatchObject({
			total: 41,
			has_more: true,
			next_page: 3,
			orders: [{ order_id: 'o1', amount: '2,500.00 ETB', product: { title: 'Leather Bag' }, customer: { email: 'abebe@example.com' } }]
		});
		expect(text(r)).toMatch(/\| `o1` \| paid \| 2,500.00 ETB \| Leather Bag/);
	});
});

describe('withdrawals', () => {
	const withdrawal = {
		_id: 'a'.repeat(24),
		status: 'completed',
		amount: 10000,
		feeAmount: 700,
		taxAmount: 0,
		netAmount: 9300,
		currency: 'ETB',
		gateway: 'telebirr',
		account: '251911223344',
		createdAt: '2026-10-16T09:00:00.000Z'
	};
	const args = { amount_minor: 10000, gateway: 'telebirr', account: '251911223344', idempotency_key: 'payout-0001' };

	it('quotes offline with the 7% default', async () => {
		const { call, calls } = await connect();
		const r = await call('jami_quote_withdrawal', { amount_minor: 2_000_000 });
		expect(calls).toHaveLength(0);
		expect(r.structuredContent).toMatchObject({ fee_minor: 140_000, net_minor: 1_860_000, auto_payout: false, meets_minimum: true });
	});

	it('refuses sandbox payouts without calling the API', async () => {
		const { call, calls, text } = await connect({ token: TEST_TOKEN, withdrawals: true });
		const r = await call('jami_create_withdrawal', args);
		expect(r.isError).toBe(true);
		expect(text(r)).toMatch(/production organization/);
		expect(calls).toHaveLength(0);
	});

	it('sends the idempotency key as a header', async () => {
		const { call, calls } = await connect({ token: LIVE_TOKEN, withdrawals: true }, () => ({ status: 201, body: withdrawal }));
		const r = await call('jami_create_withdrawal', { ...args, confirm: true });
		expect(r.structuredContent).toMatchObject({ net_minor: 9300, status: 'completed' });
		expect(calls[0]!.headers['idempotency-key']).toBe('payout-0001');
		expect(calls[0]!.body).toEqual({ amount: 10000, gateway: 'telebirr', account: '251911223344' });
	});

	it('asks the user to confirm when the client supports elicitation', async () => {
		const { client, call, calls } = await connect({ token: LIVE_TOKEN, withdrawals: true }, () => ({ body: withdrawal }), {
			capabilities: { elicitation: {} }
		});
		let asked = '';
		client.setRequestHandler(ElicitRequestSchema, async (req) => {
			asked = req.params.message;
			return { action: 'decline' };
		});
		const r = await call('jami_create_withdrawal', args);
		expect(asked).toMatch(/100.00 ETB to telebirr 251911223344/);
		expect(r.isError).toBe(true);
		expect(calls).toHaveLength(0);
	});

	it('names the daily cap when the API returns it as a 429', async () => {
		const { call, text } = await connect({ token: LIVE_TOKEN, withdrawals: true }, () => ({
			status: 429,
			body: { error: 'Daily payout limit reached for this organization' }
		}));
		expect(text(await call('jami_create_withdrawal', { ...args, confirm: true }))).toMatch(/rolling-24h payout cap/);
	});

	it('waits for confirm: true when the client cannot show a prompt (always over HTTP)', async () => {
		const { call, calls, text } = await connect({ token: LIVE_TOKEN, withdrawals: true }, () => ({ body: withdrawal }));
		const r = await call('jami_create_withdrawal', args);
		expect(r.isError).toBe(true);
		expect(text(r)).toMatch(/Withdraw 100\.00 ETB to telebirr 251911223344\? About 93\.00 ETB arrives after the 7% fee/);
		expect(calls).toHaveLength(0);
	});
});

describe('webhooks', () => {
	const secret = 'whsec_test';

	it('round-trips: a generated test delivery verifies', async () => {
		const { call } = await connect({ webhookSecret: secret });
		const made = await call('jami_create_test_webhook', { type: 'order.completed' });
		const { payload, signature } = made.structuredContent as { payload: string; signature: string };
		expect(JSON.parse(payload)).toMatchObject({ type: 'order.completed', livemode: false, data: { status: 'paid' } });

		const ok = await call('jami_verify_webhook', { payload, signature });
		expect(ok.structuredContent).toMatchObject({ valid: true, event_type: 'order.completed' });

		const tampered = await call('jami_verify_webhook', { payload: payload.replace('15000', '15001'), signature });
		expect(tampered.isError).toBeFalsy();
		expect(tampered.structuredContent).toMatchObject({ valid: false });
	});

	it('matches the dispatcher signature scheme', async () => {
		const { call } = await connect();
		const r = await call('jami_create_test_webhook', { type: 'withdrawal.paid', secret });
		const { payload, signature } = r.structuredContent as { payload: string; signature: string };
		const [, t, v1] = /^t=(\d+),v1=([a-f0-9]{64})$/.exec(signature)!;
		expect(v1).toBe(createHmac('sha256', secret).update(`${t}.${payload}`).digest('hex'));
	});

	it('delivers to a local target and reports the status', async () => {
		const { call, calls } = await connect({ webhookSecret: secret }, (c) =>
			c.url === 'http://localhost:3000/hook' ? { status: 200, body: { received: true } } : undefined
		);
		const r = await call('jami_create_test_webhook', { type: 'order.created', target_url: 'http://localhost:3000/hook' });
		expect(r.structuredContent).toMatchObject({ delivery_status: 200 });
		expect(calls[0]!.headers['X-JamiDev-Signature']).toMatch(/^t=\d+,v1=/);
	});

	it.each([
		'subscription.created',
		'subscription.renewed',
		'subscription.payment_failed',
		'subscription.updated',
		'subscription.canceled'
	])('generates and verifies a %s delivery', async (type) => {
		const { call } = await connect({ webhookSecret: secret });
		const made = await call('jami_create_test_webhook', { type });
		expect(made.isError).toBeFalsy();
		const { payload, signature } = made.structuredContent as { payload: string; signature: string };
		const event = JSON.parse(payload);
		expect(event.data).toMatchObject({ id: expect.stringMatching(/^sub_/), amount: 10000, interval: 'month' });
		if (type === 'subscription.payment_failed') {
			expect(event.data).toMatchObject({ status: 'past_due', charge: { status: 'failed' }, nextRetryAt: expect.any(String) });
		}
		if (type === 'subscription.updated') expect(event.data).toMatchObject({ change: 'cancel_scheduled', changedBy: 'customer' });
		const verified = await call('jami_verify_webhook', { payload, signature });
		expect(verified.structuredContent).toMatchObject({ valid: true, event_type: type });
	});

	it('drops target_url when delivery is disabled (HTTP mode)', async () => {
		const { client } = await connect({ allowWebhookDelivery: false });
		const tool = (await client.listTools()).tools.find((t) => t.name === 'jami_create_test_webhook')!;
		expect(Object.keys(tool.inputSchema.properties ?? {})).not.toContain('target_url');
	});
});

describe('docs', () => {
	const llms = `# Introduction (/docs)

JamiDev is Jami's payments layer.

# Webhooks (/docs/webhooks)

## Verify the signature

Use the raw body. X-JamiDev-Signature carries t and v1.

# Checkout (/docs/api/checkout)

POST /checkout creates a session.`;

	const route = (c: { url: string }) => (c.url === 'https://docs.test/llms-full.txt' ? { body: null, text: llms } : undefined);

	it('ranks pages and reads them by any path form', async () => {
		const { call, calls } = await connect({}, route);
		const s = await call('jami_search_docs', { query: 'verify webhook signature' });
		expect((s.structuredContent as { results: { path: string }[] }).results[0]!.path).toBe('/docs/webhooks');

		for (const path of ['/docs/api/checkout', 'api/checkout', 'https://docs.test/docs/api/checkout.md']) {
			const r = await call('jami_read_doc', { path });
			expect(r.structuredContent, path).toMatchObject({ title: 'Checkout' });
		}
		expect(calls.filter((c) => c.url.endsWith('llms-full.txt'))).toHaveLength(1); // cached
	});

	it('shares one cache across servers (HTTP builds a server per request)', async () => {
		const shared = mockFetch(route);
		const docs = new DocsIndex('https://docs.test', shared.fetch);
		for (const query of ['verify webhook signature', 'checkout session']) {
			const { call } = await connect({}, route, {}, { docs });
			expect((await call('jami_search_docs', { query })).isError, query).toBeFalsy();
		}
		expect(shared.calls).toHaveLength(1);
	});

	it('lists real pages when a path is wrong', async () => {
		const { call, text } = await connect({}, route);
		const r = await call('jami_read_doc', { path: 'nope' });
		expect(r.isError).toBe(true);
		expect(text(r)).toMatch(/`\/docs\/webhooks`/);
	});
});

describe('prompts and resources', () => {
	it('exposes the integration prompts and reference', async () => {
		const { client } = await connect();
		const prompts = (await client.listPrompts()).prompts.map((p) => p.name).sort();
		expect(prompts).toEqual(['debug_payment', 'go_live_checklist', 'integrate_jami']);
		const p = await client.getPrompt({ name: 'integrate_jami', arguments: { stack: 'Hono + Bun' } });
		expect((p.messages[0]!.content as { text: string }).text).toMatch(/Hono \+ Bun/);
		const ref = await client.readResource({ uri: 'jami://reference' });
		expect((ref.contents[0] as { text: string }).text).toMatch(/251900000001/);
	});
});

describe('cli', () => {
	it('parses flags over env', () => {
		const o = parseCli(['--http', '--port', '4000', '--read-only'], { JAMI_TOKEN: TEST_TOKEN, JAMI_ENABLE_WITHDRAWALS: 'true' });
		expect(o).toMatchObject({ transport: 'http', port: 4000, readOnly: true, withdrawals: true, token: TEST_TOKEN, host: '127.0.0.1' });
		expect(() => parseCli(['--port', 'abc'], {})).toThrow(/Invalid port/);
	});
});

describe('format', () => {
	it('prints rates without float noise', async () => {
		const { formatPercent } = await import('../src/format.js');
		expect(formatPercent(0.07)).toBe('7%');
		expect(formatPercent(0.075)).toBe('7.5%');
		const { call, text } = await connect();
		expect(text(await call('jami_quote_withdrawal', { amount_minor: 500000 }))).toMatch(/Fee \(7%\)/);
	});
});
