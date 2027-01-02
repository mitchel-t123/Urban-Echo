// Portal smoke test. Expects docs/ to be served on http://localhost:9876.
const { chromium } = require('playwright');

const BASE = 'http://localhost:9876/portal.html';
// [trigger button id, modal id]. Real mouse clicks, so a button covered by another element fails too.
const TRIGGERS = [
  ['openRiskBtn', 'riskModal'],
  ['openIncidentBtn', 'incidentModal'],
  ['openContactsBtn', 'contactsModal'],
  ['openInductionBtn', 'inductionModal'],
  ['openFeedback', 'feedbackModal'],
  ['openPortalHelp', 'portalHelpModal'],
];
const NEEDS_INLINE_ONCLICK = ['openRiskBtn', 'openIncidentBtn', 'openContactsBtn', 'openInductionBtn'];

(async () => {
  const browser = await chromium.launch({ args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(5000);
  // Localhost only: no Clerk redirect to /login mid-run and no flaky CDN calls.
  await page.route(u => u.hostname !== 'localhost', r => r.abort());
  await page.goto(BASE);
  await page.evaluate(() => {
    document.body.classList.remove('auth-pending');
    const loader = document.getElementById('authLoader');
    if (loader) { loader.classList.remove('show'); loader.style.display = 'none'; }
  });
  await page.waitForTimeout(400);

  let failed = false;
  const report = (ok, msg) => { console.log((ok ? 'PASS ' : 'FAIL ') + msg); if (!ok) failed = true; };

  // A modal nested in another modal or in a display:none element can never be shown.
  const problems = await page.evaluate(() => {
    const out = [];
    for (const m of document.querySelectorAll('.modal-overlay, .hb-modal')) {
      for (let p = m.parentElement; p && p !== document.body; p = p.parentElement) {
        if (p.matches('.modal-overlay, .hb-modal')) out.push('#' + m.id + ' is nested inside modal #' + p.id);
        else if (getComputedStyle(p).display === 'none') out.push('#' + m.id + ' is inside a display:none element (' + (p.id ? '#' + p.id : p.tagName) + ')');
      }
    }
    const seen = {};
    for (const el of document.querySelectorAll('[id]')) seen[el.id] = (seen[el.id] || 0) + 1;
    for (const id in seen) if (seen[id] > 1) out.push('duplicate id "' + id + '" x' + seen[id]);
    return out;
  });
  problems.forEach(p => report(false, p));
  if (!problems.length) report(true, 'modals are top-level and ids are unique');

  for (const [btnId, modalId] of TRIGGERS) {
    try {
      if (NEEDS_INLINE_ONCLICK.includes(btnId)) {
        const has = await page.evaluate(id => { const b = document.getElementById(id); return !!(b && b.getAttribute('onclick')); }, btnId);
        if (!has) { report(false, btnId + ' has no inline onclick'); continue; }
      }
      const btn = page.locator('#' + btnId);
      await btn.scrollIntoViewIfNeeded();
      await btn.click();
      await page.waitForTimeout(200);
      const shown = await page.evaluate(id => {
        const el = document.getElementById(id);
        const r = el.getBoundingClientRect();
        const hit = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
        return r.width > 0 && r.height > 0 && !!hit && el.contains(hit);
      }, modalId);
      report(shown, btnId + ' => ' + modalId + (shown ? ' is visible' : ' did not become visible'));
      await page.evaluate(id => document.getElementById(id).classList.remove('open'), modalId);
    } catch (e) {
      report(false, btnId + ' => ' + modalId + ': ' + e.message.split('\n')[0]);
    }
  }

  // The SOPs page must show the same logo image in its top bar as the portal, not a text wordmark.
  const logoOf = () => page.evaluate(() => {
    const el = document.querySelector('nav .nav-logo');
    if (!el || el.tagName !== 'IMG') return { tag: el ? el.tagName : null };
    const a = el.closest('a');
    return { file: (el.getAttribute('src') || '').split('/').pop(), alt: el.alt, height: Math.round(el.getBoundingClientRect().height), loaded: el.complete && el.naturalWidth > 0, text: (a.textContent || '').trim() };
  });
  const portalLogo = await logoOf();
  await page.route('https://clerk.urbanecho.com.au/**', r => r.fulfill({
    contentType: 'application/javascript',
    headers: { 'access-control-allow-origin': '*' },
    body: "window.Clerk={load:async()=>{},user:{emailAddresses:[{emailAddress:'crew@example.com'}],publicMetadata:{role:'team'}}};",
  }));
  for (const sub of ['sops', 'venuechecklist']) {
    await page.goto('http://localhost:9876/portal/' + sub + '/index.html');
    await page.waitForFunction(() => !document.body.classList.contains('auth-pending'));
    await page.waitForTimeout(300);
    const subLogo = await logoOf();
    report(portalLogo.file === 'logo.png' && portalLogo.loaded && JSON.stringify(subLogo) === JSON.stringify(portalLogo),
      '/portal/' + sub + ' top bar shows the same logo image as the portal' + (JSON.stringify(subLogo) === JSON.stringify(portalLogo) ? '' : ' (portal ' + JSON.stringify(portalLogo) + ', page ' + JSON.stringify(subLogo) + ')'));
  }

  // the handbook links and every page image of the viewer must exist
  await page.goto('http://localhost:9876/portal.html');
  const hb = await page.evaluate(() => ({
    pdfs: [...new Set([...document.querySelectorAll('a[href*="employee-handbook"]')].map(a => a.getAttribute('href').split('#')[0]))],
    first: document.getElementById('handbookImg').getAttribute('src'),
  }));
  const urls = hb.pdfs.map(h => h.replace(/^https:\/\/www\.urbanecho\.com\.au\//, 'http://localhost:9876/')).map(h => h.startsWith('http') ? h : 'http://localhost:9876/' + h);
  for (let n = 1; n <= 18; n++) urls.push('http://localhost:9876/handbook-pages/page-' + String(n).padStart(2, '0') + '.jpg');
  const bad = [];
  for (const u of urls) { const res = await page.request.get(u); if (!res.ok()) bad.push(u + ' ' + res.status()); }
  const edition = await page.evaluate(() => (document.querySelector('#handbookSection p') || {}).textContent);
  report(/^2027 Edition/.test(edition), 'the handbook section says 2027 Edition' + (/^2027 Edition/.test(edition) ? '' : ' (' + edition + ')'));
  report(bad.length === 0 && hb.pdfs.length > 0 && hb.pdfs.every(h => /handbook-2027\.pdf$/.test(h)), 'handbook links all point at the 2027 PDF, and the PDF and all 18 page images load' + (bad.length ? ' ' + JSON.stringify(bad) : ''));

  // SOPs page: crew see no payroll list; the owner sees only the payroll SOP, open; the general venue checklist lives on its own page
  const sopsView = () => page.evaluate(() => ({ cards: [...document.querySelectorAll('.sop-card')].filter(c => c.offsetParent).map(c => c.querySelector('.sop-card-title').textContent + (c.classList.contains('open') ? ' (open)' : '')), none: !!document.getElementById('sop-none').offsetParent, venue: !!document.getElementById('sop-venue') }));
  await page.goto('http://localhost:9876/portal/sops/index.html');
  await page.waitForFunction(() => !document.body.classList.contains('auth-pending'));
  await page.waitForTimeout(300);
  let sv = await sopsView();
  report(sv.cards.length === 0 && sv.none && !sv.venue, 'SOPs page for crew: no payroll list, a friendly note, and no general venue checklist' + (sv.cards.length === 0 && sv.none && !sv.venue ? '' : ' ' + JSON.stringify(sv)));
  await page.unroute('https://clerk.urbanecho.com.au/**');
  await page.route('https://clerk.urbanecho.com.au/**', r => r.fulfill({ contentType: 'application/javascript', headers: { 'access-control-allow-origin': '*' },
    body: "window.Clerk={load:async()=>{},user:{emailAddresses:[{emailAddress:'mitchel@urbanecho.com.au'}],publicMetadata:{}}};" }));
  await page.goto('http://localhost:9876/portal/sops/index.html');
  await page.waitForFunction(() => !document.body.classList.contains('auth-pending'));
  await page.waitForTimeout(300);
  sv = await sopsView();
  report(sv.cards.join() === 'How To Do Payroll (open)' && !sv.none, 'SOPs page for the owner: just the payroll SOP, open' + (sv.cards.join() === 'How To Do Payroll (open)' ? '' : ' ' + JSON.stringify(sv)));

  await browser.close();
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
