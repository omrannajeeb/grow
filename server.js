import crypto from 'crypto';
import dotenv from 'dotenv';
import express from 'express';
import morgan from 'morgan';

dotenv.config();

const app = express();
const port = process.env.PORT || 3000;
const growSecret = process.env.GROW_WEBHOOK_SECRET || '';
const signatureHeaderName = (process.env.GROW_SIGNATURE_HEADER || 'x-grow-signature').toLowerCase();
const metaPixelId = process.env.META_PIXEL_ID || '';
const metaAccessToken = process.env.META_ACCESS_TOKEN || '';
const metaTestEventCode = process.env.META_TEST_EVENT_CODE || '';
const deliveryApiUrl = process.env.DELIVERY_API_URL || 'https://g-group-plus.olivery.io/create_order';
const deliveryLogin = process.env.DELIVERY_LOGIN || '';
const deliveryPassword = process.env.DELIVERY_PASSWORD || '';
const deliveryDb = process.env.DELIVERY_DB || '';
const deliveryOrderTypeId = process.env.DELIVERY_ORDER_TYPE_ID || '1';
const deliveryDefaultArea = process.env.DELIVERY_DEFAULT_AREA || 'مناطق المركز ( מרכז )';

app.use(morgan('combined'));
app.use(
  express.json({
    verify: (req, res, buf) => {
      req.rawBody = buf;
    }
  })
);

app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

app.post('/grow/meta-purchase', verifyGrowSignature, async (req, res) => {
  try {
    if (!metaPixelId || !metaAccessToken) {
      throw new Error('META_PIXEL_ID or META_ACCESS_TOKEN is missing');
    }

    const eventPayload = buildMetaEvent(req);
    const metaResponse = await sendToMeta(eventPayload);

    res.status(200).json({ status: 'forwarded', metaResponse });
  } catch (error) {
    console.error('Failed to process webhook', error);
    res.status(500).json({ error: error.message });
  }
});

app.post('/grow/delivery-order', verifyGrowSignature, async (req, res) => {
  try {
    ensureDeliveryCredentials();

    const deliveryPayload = buildDeliveryOrderPayload(req.body);
    const deliveryResponse = await sendToDeliveryCompany(deliveryPayload);

    res.status(200).json({ status: 'forwarded', deliveryResponse });
  } catch (error) {
    console.error('Failed to forward order to delivery company', error);
    res.status(500).json({ error: error.message });
  }
});

function verifyGrowSignature(req, res, next) {
  if (!growSecret) {
    console.warn('GROW_WEBHOOK_SECRET not set; skipping signature validation');
    return next();
  }

  if (!req.rawBody || !req.rawBody.length) {
    return res.status(400).json({ error: 'Missing raw request body for signature verification' });
  }

  const receivedSignature = req.get(signatureHeaderName);
  if (!receivedSignature) {
    return res.status(401).json({ error: `Missing ${signatureHeaderName} header` });
  }

  const expectedSignature = crypto.createHmac('sha256', growSecret).update(req.rawBody).digest('hex');

  const receivedBuffer = Buffer.from(receivedSignature);
  const expectedBuffer = Buffer.from(expectedSignature);

  if (receivedBuffer.length !== expectedBuffer.length) {
    return res.status(401).json({ error: 'Invalid webhook signature' });
  }

  if (!crypto.timingSafeEqual(receivedBuffer, expectedBuffer)) {
    return res.status(401).json({ error: 'Invalid webhook signature' });
  }

  next();
}

function buildMetaEvent(req) {
  const body = req.body || {};
  const transactionId = body.transaction_id || body.order_id || crypto.randomUUID();
  const value = Number(body.amount || body.total || 0);
  const currency = (body.currency || 'USD').toUpperCase();
  const customer = body.customer || {};

  const userIp = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.ip;
  const userAgent = req.get('user-agent');

  const userData = {
    em: hashSha256(customer.email || body.email),
    ph: hashSha256(normalizePhone(customer.phone || body.phone)),
    client_ip_address: userIp,
    client_user_agent: userAgent
  };

  const customData = {
    currency,
    value,
    contents: body.items,
    order_id: transactionId
  };

  const event = {
    event_name: 'Purchase',
    event_time: Math.floor(Date.now() / 1000),
    event_id: transactionId,
    action_source: 'website',
    user_data: removeEmpty(userData),
    custom_data: removeEmpty(customData)
  };

  const payload = { data: [event] };
  if (metaTestEventCode) {
    payload.test_event_code = metaTestEventCode;
  }

  return payload;
}

async function sendToMeta(payload) {
  const url = new URL(`https://graph.facebook.com/v19.0/${metaPixelId}/events`);
  url.searchParams.set('access_token', metaAccessToken);

  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });

  const data = await response.json();
  if (!response.ok) {
    throw new Error(`Meta API error: ${response.status} ${JSON.stringify(data)}`);
  }

  return data;
}

function buildDeliveryOrderPayload(body = {}) {
  const customer = body.customer || {};
  const shipping = body.shipping || {};
  const delivery = body.delivery || {};

  const transactionId = firstDefined(body.reference_id, body.transaction_id, body.order_id, crypto.randomUUID());
  const cost = coerceNumber(firstDefined(body.cost, body.total, body.amount), 0);
  const orderType = firstDefined(body.order_type_id, deliveryOrderTypeId);

  const params = removeEmpty({
    login: deliveryLogin,
    password: deliveryPassword,
    db: deliveryDb,
    customer_address: firstDefined(body.customer_address, shipping.address, shipping.full_address, customer.address, body.address),
    customer_mobile: normalizePhone(firstDefined(body.customer_mobile, shipping.phone, customer.phone, body.phone)),
    customer_area: firstDefined(
      body.customer_area,
      shipping.area,
      customer.area,
      delivery.default_integration_area,
      body.default_integration_area,
      deliveryDefaultArea
    ),
    customer_name: firstDefined(body.customer_name, shipping.name, customer.name, body.name),
    reference_id: transactionId,
    cost,
    order_type_id: orderType != null ? String(orderType) : undefined,
    note: firstDefined(body.note, delivery.note, body.delivery_note, body.internal_note, body.comments),
    paid: coerceBoolean(firstDefined(body.paid, body.payment_status), false),
    delivery_fee_on_customer: coerceBoolean(firstDefined(body.delivery_fee_on_customer, delivery.fee_on_customer), false),
    delivery_fee_on_sender: coerceBoolean(firstDefined(body.delivery_fee_on_sender, delivery.fee_on_sender), false),
    product_note: firstDefined(body.product_note, buildProductNoteFromItems(body.items))
  });

  return {
    jsonrpc: '2.0',
    params
  };
}

async function sendToDeliveryCompany(payload) {
  const response = await fetch(deliveryApiUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });

  const responseText = await response.text();
  let data;

  try {
    data = responseText ? JSON.parse(responseText) : {};
  } catch (error) {
    data = responseText;
  }

  if (!response.ok) {
    throw new Error(`Delivery API error: ${response.status} ${JSON.stringify(data)}`);
  }

  return data;
}

function ensureDeliveryCredentials() {
  if (!deliveryLogin || !deliveryPassword || !deliveryDb) {
    throw new Error('Delivery credentials missing. Set DELIVERY_LOGIN, DELIVERY_PASSWORD, and DELIVERY_DB environment variables.');
  }
}

function hashSha256(value) {
  if (!value) return undefined;
  const normalized = String(value).trim().toLowerCase();
  return crypto.createHash('sha256').update(normalized).digest('hex');
}

function normalizePhone(value) {
  if (!value) return undefined;
  return String(value).replace(/[^0-9]/g, '');
}

function removeEmpty(obj) {
  return Object.fromEntries(
    Object.entries(obj).filter(([_, value]) => value !== undefined && value !== null && value !== '')
  );
}

function firstDefined(...values) {
  for (const value of values) {
    if (value !== undefined && value !== null && value !== '') {
      return value;
    }
  }
  return undefined;
}

function coerceBoolean(value, fallback = false) {
  if (typeof value === 'boolean') {
    return value;
  }

  if (typeof value === 'number') {
    if (value === 1) return true;
    if (value === 0) return false;
  }

  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (['true', '1', 'yes', 'y', 'paid'].includes(normalized)) return true;
    if (['false', '0', 'no', 'n', 'unpaid'].includes(normalized)) return false;
  }

  return fallback;
}

function coerceNumber(value, fallback = 0) {
  if (value === undefined || value === null || value === '') {
    return fallback;
  }

  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function buildProductNoteFromItems(items) {
  if (!Array.isArray(items) || items.length === 0) {
    return undefined;
  }

  const productDescriptions = items.map((item) => {
    const normalizedItem = item || {};
    const quantity = firstDefined(normalizedItem.quantity, normalizedItem.qty, 1);
    const label = firstDefined(normalizedItem.name, normalizedItem.title, normalizedItem.description, 'item');
    const variant = firstDefined(normalizedItem.variant, normalizedItem.option, normalizedItem.sku);
    return [`${quantity}x ${label}`, variant ? `(${variant})` : null].filter(Boolean).join(' ');
  });

  return productDescriptions.join(', ');
}

app.listen(port, () => {
  console.log(`Grow webhook listening on port ${port}`);
});
