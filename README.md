# ORVIX TG&WP STORE — Payment Fix Build

Node.js + Telegraf + Firebase Realtime Database + ORVIX PAY.

## Render settings
- Service: Web Service
- Root Directory: leave blank
- Build Command: `npm install`
- Start Command: `npm start`

## Files
All JavaScript files are at repository root. Do not put them inside another `src` folder for this build.

## Render environment variables
Set `BOT_TOKEN`, `OWNER_ID`, `FIREBASE_DATABASE_URL`, `FIREBASE_SERVICE_ACCOUNT_PATH`, `ORVIX_API_KEY`, `ORVIX_BASE_URL`, `PUBLIC_BASE_URL`, `PAYMENT_REDIRECT_URL`, `DEFAULT_LANGUAGE`, `STORE_NAME`, and `SUPPORT_USERNAME` as needed.

Use a Render Secret File named `serviceAccount.json` containing a newly generated Firebase Admin service-account JSON. Set:
`FIREBASE_SERVICE_ACCOUNT_PATH=/etc/secrets/serviceAccount.json`

Set `PAYMENT_REDIRECT_URL` to exactly:
`https://YOUR-RENDER-SERVICE.onrender.com/payment-return`

## Payment flow
1. The bot creates an ORVIX PAY order and stores it under `paymentOrders/{orderId}`.
2. The user pays using the Pay Now button.
3. The user can press Check Payment; the return URL also checks status.
4. The server independently requests ORVIX PAY `order-status`. It never trusts `zp_result` from the browser.
5. Only provider status `success` credits the wallet.
6. Wallet balance, credit ledger and transaction history are updated in one Firebase root transaction, keyed by provider order ID. Repeated checks/callbacks do not credit the same order twice.

## Firebase rules
For this server-side Admin SDK application, client rules can deny public access:
```json
{
  "rules": {
    ".read": false,
    ".write": false
  }
}
```

## Important
- Never upload `.env` or `serviceAccount.json` to GitHub.
- Revoke any credentials exposed in screenshots/chat and replace them with new values.
- Test with a small amount before production.
- This project is for lawful digital goods/services that you own or are authorized to distribute. Do not use it to trade third-party account credentials or one-time login codes.

## Product management update

Admin → Add Product now uses a guided button/text flow:
1. Choose an existing category by its display name (the database category key is selected internally; admins do not type category IDs).
2. Enter product name, price, description, choose a country, and enter stock.
3. The product is saved and a new-product announcement is automatically sent to registered, unblocked users.

Admin → Broadcast remains available for manually sending a custom announcement. The completion report shows sent, failed, and blocked/skipped counts. Country is a catalogue label; use this store only for lawful digital goods/services and do not list accounts, credentials, or login/OTP access.

## Admin management added
- Product manager: select products from inline buttons, edit name/price/description/country/stock, enable/disable, and confirm deletion.
- Order manager: view recent orders, inspect order details, and set pending/processing/completed/cancelled status. The customer receives a status notification.
- Category manager: list, rename, enable/disable, and delete empty categories.
- Add product wizard uses category buttons and separate name, price, description, country, and stock steps; successful publishing triggers a new-product broadcast.
- Admin broadcast sends a text announcement and reports sent/failed/skipped counts.

Deploy by replacing the existing root-level project files in GitHub. Keep Render environment variables and Secret Files intact. Back up Firebase data before deploying.
