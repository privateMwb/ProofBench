import { initVerifyPanel } from './verify-panel.js';
import { CLAIMS, VERIFY_SIGS } from './hashmappro-claims.js';

initVerifyPanel(document.getElementById('verify-root'), {
  moduleUrl: new URL('../wasm/hashmappro/hashmappro_verify.js', import.meta.url),
  sigs: VERIFY_SIGS,
  claims: CLAIMS,
});
