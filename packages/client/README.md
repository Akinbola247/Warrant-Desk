# @warrant-desk/client

Private USDC payments with lawful access, in your own web app. Your users get
accounts controlled by passkeys made on your site; balances and payment
amounts are encrypted on Stellar; Warrant Desk pays the network fees.

```ts
import { WarrantDesk } from '@warrant-desk/client';

const wd = await WarrantDesk.connect({ publishableKey: 'pk_test_…', apiUrl: 'https://warrant-desk.fly.dev/api' });
const account = await wd.createAccount({ name: 'ada@example.com' });
await account.ready();
await account.enablePayments();
await account.faucet();          // test mode: 10 test USDC
await account.moveIn();
await account.pay('C…', '2.50');
```

Get keys, and add your site's web address, in the Warrant Desk developer
console (Developers, in the menu). The full documentation is at
`/developers/docs` on the Warrant Desk site.

Runs in browsers with passkeys that support the PRF extension: recent Chrome,
Edge and Safari, and most phones. Use a bundler such as Vite: the proving
backend loads WebAssembly and a worker.
