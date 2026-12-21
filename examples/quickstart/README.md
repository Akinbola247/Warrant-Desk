# Quickstart: private USDC in your own product

A small product that uses both Warrant Desk SDKs:

- **The page** (`src/main.ts`, `@warrant-desk/client`): a person creates an
  account with a passkey, turns on private payments, gets test USDC, makes it
  private, pays another account and withdraws. It shows the notices Warrant
  Desk asks products to show.
- **The server** (`server.ts`, `@warrant-desk/server`): receives Warrant
  Desk's signed webhooks, checks each signature and shows the last fifty on
  the page. `GET /accounts` lists your app's accounts with the secret key.

## Run it

1. Sign in to Warrant Desk, open **Developers** and create an app. Copy both
   keys; the secret key is shown once.
2. Under **Settings**, add `http://localhost:5199` to the allowed web
   addresses.
3. Copy `.env.example` to `.env` and fill in the keys. Point
   `VITE_WD_API_URL` and `WD_API_URL` at the Warrant Desk you use.
4. Under **Webhooks**, add an endpoint and copy its signing secret into
   `WD_WEBHOOK_SECRET`:
   - Warrant Desk on your machine (`scripts/local.sh start`): use
     `http://localhost:5198/webhooks`.
   - The hosted service only delivers to public `https` addresses: expose port
     5198 with a tunnel and use that address.
5. Start both:

   ```sh
   pnpm install
   pnpm --filter warrant-desk-quickstart server   # the webhook server, :5198
   pnpm --filter warrant-desk-quickstart dev      # the page, http://localhost:5199
   ```

Open http://localhost:5199 in a browser with passkeys that support PRF:
recent Chrome, Edge or Safari. To try a payment, create a second account in
another browser profile and pay its address.

## Outside this repository

Install the packages from the Warrant Desk you use, until they are on npm:

```sh
npm install https://warrant-desk.fly.dev/api/sdk/warrant-desk-client.tgz \
            https://warrant-desk.fly.dev/api/sdk/warrant-desk-server.tgz
```

The full documentation is at `/developers/docs` on the Warrant Desk site.
