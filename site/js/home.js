import { LIBRARIES } from './libraries.js';
import { getMainStatus, timeAgo } from './status.js';

const LABEL = { passing: 'passing', failing: 'failing', running: 'building' };
const CLASS = { passing: 'live', failing: 'fail', running: 'run' };

const grid = document.getElementById('libs');
for (const lib of LIBRARIES) {
  const live = lib.status === 'live';
  const el = document.createElement(live ? 'a' : 'div');
  el.className = 'lib' + (live ? '' : ' soon');
  if (live) el.href = `./${lib.slug}/`;

  const h = document.createElement('h3');
  const name = document.createElement('span');
  name.textContent = lib.name;
  const badge = document.createElement('span');
  badge.className = 'badge' + (live ? ' live' : '');
  badge.textContent = live ? 'live' : 'soon';
  h.append(name, badge);

  const p = document.createElement('p');
  p.textContent = lib.blurb;
  el.append(h, p);
  grid.append(el);

  // For live libraries, replace the static badge with the CI state of the repo's main branch.
  // Rendering is never blocked: if the API is unavailable the plain "live" badge stays.
  if (live && lib.repo) {
    getMainStatus(lib.repo).then((s) => {
      if (!LABEL[s.state]) return;
      badge.className = `badge ${CLASS[s.state]}`;
      badge.textContent = LABEL[s.state];
      const ci = document.createElement('small');
      ci.className = `ci ci-${s.state}`;
      ci.textContent = `main · ${s.passed}/${s.total} checks · ${timeAgo(s.checkedAt)}`;
      el.title = `${lib.repo} main: ${LABEL[s.state]}`;
      p.after(ci);
    });
  }
}
