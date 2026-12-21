# @warrant-desk/server

Your app's Warrant Desk accounts and events, and signed webhooks, from your
server. No dependencies. Needs your app's secret key: never put it in a web
page.

```ts
import { WarrantDeskServer, verifyWebhook } from '@warrant-desk/server';

const wd = new WarrantDeskServer({ secretKey: process.env.WD_SECRET_KEY!, apiUrl: 'https://warrant-desk.fly.dev/api' });
const accounts = await wd.accounts.list();
await wd.accounts.update(accounts[0].address, { reference: 'user_123' });

// In your webhook handler, with the raw request body:
const event = verifyWebhook(rawBody, req.headers['wd-signature'], process.env.WD_WEBHOOK_SECRET!);
```

The full documentation is at `/developers/docs` on the Warrant Desk site.
