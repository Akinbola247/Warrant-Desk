/** The Stellar SDK's XDR helpers expect Node's Buffer; browsers have none. Installed once, before anything else runs. */
import { Buffer } from 'buffer';

(globalThis as { Buffer?: typeof Buffer }).Buffer ??= Buffer;
