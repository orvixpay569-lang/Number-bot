# ORVIX TG&WP STORE

Node.js + Telegraf + Firebase Realtime Database + ORVIX PAY.

## Requirements
- Node.js 18+
- Telegram bot token from BotFather
- Firebase project with Realtime Database enabled
- Firebase service-account JSON
- ORVIX PAY API key
- Public HTTPS URL for payment callback

## Setup
1. Extract the ZIP and open this folder in a terminal.
2. Run `npm install`.
3. Copy `.env.example` to `.env` and fill every required value.
4. Download a Firebase service-account JSON and save it as `serviceAccount.json`.
5. In Firebase Realtime Database rules, deny client access. This bot accesses the database using Admin SDK:
   ```json
   {
     "rules": {
       ".read": false,
       ".write": false
     }
   }
   ```
6. Set `PAYMENT_REDIRECT_URL` to `https://YOUR-DOMAIN/payment-return`.
7. Run `npm start`.

## First admin
Set `OWNER_ID` to your numeric Telegram user ID. Use `/id` with the bot to see your ID.

## Admin commands
- `/admin` — open admin panel
- `/id` — show your Telegram ID
- `/help` — help

Admin panel supports adding/editing/deleting categories and products, managing stock status, users, channel gate, T&C, custom buttons, broadcast and order status.

## Product safety
Use this store for lawful digital products and services that you own or are authorized to distribute. Do not list third-party account credentials, OTPs, access tokens, or accounts obtained without authorization.

## ORVIX PAY flow
The bot creates an order server-side, stores the pending payment, and sends the payment URL. The callback endpoint independently checks `/api/developer/order-status/:orderId` using `X-OrvixAPI-Key`. It does not trust `zp_result`. Wallet credit is idempotent per provider order ID.

## Production checklist
- Use HTTPS and a stable host.
- Keep `.env` and `serviceAccount.json` private.
- Set Firebase rules to deny public reads/writes.
- Use a unique strong bot token and rotate exposed credentials.
- Test payments using small amounts before launch.
- Configure a support contact and force-join channel in Admin.
