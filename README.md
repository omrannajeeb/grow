# Grow → Meta webhook bridge

This project exposes a single HTTPS endpoint that receives Grow payment webhooks and forwards the data to Meta's Conversions API, so purchases are recorded alongside the Meta Pixel snippet already embedded on your site. The production deployment currently lives at `https://leohol.onrender.com`, so point Grow Hawks at:
- `https://leohol.onrender.com/grow/meta-purchase`
- `https://leohol.onrender.com/grow/delivery-order`

## Prerequisites
- Node.js 18+
- A Grow Hawk (webhook) created for completed transactions
- Meta Pixel ID (`699139158521983`) and a System User access token with `ads_management` + `business_management`

## Configuration
1. Copy `.env.example` to `.env` and fill in the values:
   - `PORT`: local port for the server
   - `GROW_WEBHOOK_SECRET`: secret/key shown in the Grow Hawk UI
   - `GROW_SIGNATURE_HEADER`: header Grow uses for the signature (defaults to `x-grow-signature`)
   - `META_PIXEL_ID`: Pixel the events should hit
   - `META_ACCESS_TOKEN`: Meta System User token
   - `META_TEST_EVENT_CODE`: optional, useful while validating in Events Manager
   - `DELIVERY_API_URL`: optional override for the delivery company's endpoint (defaults to `https://g-group-plus.olivery.io/create_order`)
   - `DELIVERY_LOGIN`, `DELIVERY_PASSWORD`, `DELIVERY_DB`: credentials provided by the delivery company
   - `DELIVERY_ORDER_TYPE_ID`: optional default order type (defaults to `1`)
2. Install dependencies:
   ```bash
   npm install
   ```
3. Start the server locally:
   ```bash
   npm run dev
   ```

## Deploying
Deploy the `server.js` script to any Node-compatible hosting (Render, Railway, Fly.io, Azure App Service, etc.). Ensure HTTPS is enabled before pointing Grow to it.

## Configuring Grow
1. In the Hawk configuration screen:
   - **The name of the hawk:** `Meta Purchase Webhook`
   - **Link to update the company's server:** `https://your-domain.com/grow/meta-purchase`
   - **Identifier parameter:** choose the transaction field you want echoed back (for example `order_id`)
   - **Type of Hawk:** `Update after a transaction is made`
   - **Reports:** select WordPress, Payment Links, Landing Page, Grow app
2. Paste the `Webhook Secret Key` from Grow into `GROW_WEBHOOK_SECRET`.
3. Save and use the "Send Test" button to fire a sample payload. The server will log and forward the event to Meta.

## Meta validation
- Keep the Meta Pixel snippet on your site so browser-side `PageView` events still fire.
- While testing, set `META_TEST_EVENT_CODE` so the data only appears in the Events Manager Test view.
- Once events show up with status `Received`, clear the test code and redeploy.

## Delivery company forwarding
- Grow can also notify the delivery company by POSTing to `https://your-domain.com/grow/delivery-order`. The same signature validation applies, so reuse the Hawk secret.
- The server remaps the Grow payload into the delivery JSON-RPC shape and relays it to `https://g-group-plus.olivery.io/create_order` (or `DELIVERY_API_URL` if you override it).
- At minimum you must supply `DELIVERY_LOGIN`, `DELIVERY_PASSWORD`, and `DELIVERY_DB`. Other fields such as `customer_address`, `customer_mobile`, and `cost` are pulled from the webhook body; you can also send them directly if Grow already exposes them.
- Example local test:
   ```bash
   curl -X POST http://localhost:3000/grow/delivery-order \
      -H "Content-Type: application/json" \
      -H "x-grow-signature: $(printf 'sample' | openssl dgst -sha256 -hmac "$GROW_WEBHOOK_SECRET" -hex | cut -d' ' -f2)" \
      -d '{
         "customer_name": "test",
         "customer_mobile": "0599000000",
         "customer_address": "ابو شخيدم, test",
         "cost": 10,
         "paid": true,
         "note": "test",
         "items": [{ "name": "Widget", "quantity": 2 }]
      }'
   ```
- The delivery API response is returned in the webhook reply so you can confirm status codes from Grow's Hawk history screen.

## Health check
A simple `GET /health` endpoint responds with `{ status: 'ok' }` so you can monitor uptime via services like UptimeRobot or Azure Monitor.
