import { Buffer } from 'buffer';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ApiError } from './lib/client';
import App from './App';
import './styles.css';

// The Stellar SDK's XDR helpers expect Node's Buffer.
(globalThis as { Buffer?: typeof Buffer }).Buffer ??= Buffer;

const queries = new QueryClient({
  defaultOptions: {
    queries: {
      retry: (n, e) => n < 2 && !(e instanceof ApiError && e.status < 500),
      refetchOnWindowFocus: true,
    },
  },
});

// Passkeys are bound to a domain name. A loopback IP is not one, so on a
// local run move to "localhost", where the passkeys live.
const loopbackIp = location.hostname === '127.0.0.1' || location.hostname === '[::1]';
if (loopbackIp) {
  location.replace(`${location.protocol}//localhost${location.port ? `:${location.port}` : ''}${location.pathname}${location.search}${location.hash}`);
} else {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <QueryClientProvider client={queries}>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </QueryClientProvider>
    </StrictMode>,
  );
}
