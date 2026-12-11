import { initVerifyPanel } from './verify-panel.js';
import { CLAIMS, VERIFY_SIGS } from './poolallocator-claims.js';

initVerifyPanel(document.getElementById('verify-root'), {
  moduleUrl: new URL('../wasm/poolallocator/poolallocator_verify.js', import.meta.url),
  sigs: VERIFY_SIGS,
  claims: CLAIMS,
});
