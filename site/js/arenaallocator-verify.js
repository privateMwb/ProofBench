import { initVerifyPanel } from './verify-panel.js';
import { CLAIMS, VERIFY_SIGS } from './arenaallocator-claims.js';

initVerifyPanel(document.getElementById('verify-root'), {
  moduleUrl: new URL('../wasm/arenaallocator/arenaallocator_verify.js', import.meta.url),
  sigs: VERIFY_SIGS,
  claims: CLAIMS,
});
