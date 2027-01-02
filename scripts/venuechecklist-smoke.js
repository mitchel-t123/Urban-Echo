// Venue checklist (SOPs page) smoke test. Expects docs/ to be served on http://localhost:9876.
// Clerk, the database and the email service are all stood in for inside the page, so nothing is sent.
const { chromium } = require('playwright');
const BASE = process.env.BASE || 'http://localhost:9876';
let failed = false;
function check(name, ok, detail) { console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '   <-- ' + JSON.stringify(detail))); if (!ok) failed = true; }

(async () => {
  const browser = await chromium.launch({ args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(8000);
  const errors = [], dialogs = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('dialog', d => { dialogs.push(d.message()); d.accept(); });
  await page.route(u => new URL(u).hostname !== 'localhost', r => r.abort());
  await page.route('https://clerk.urbanecho.com.au/**', r => r.fulfill({
    contentType: 'application/javascript', headers: { 'access-control-allow-origin': '*' },
    body: "window.Clerk={load:async()=>{},session:{getToken:async()=>'tok'},user:{id:'user_TEST1234567890',fullName:'Sam <b>Lee</b>',emailAddresses:[{emailAddress:'sam@example.com'}],publicMetadata:{role:'team'}}};",
  }));
  await page.addInitScript(() => {
    window.__db = JSON.parse(sessionStorage.getItem('__db') || '[]'); window.__mail = []; window.__fb = []; window.__fbFail = false; window.__mailFail = false; window.__profile = [];
    window.supabase = { createClient() { return { from(table) {
      let filter = null;
      const b = {
        upsert(row) { const i = window.__db.findIndex(r => r.id === row.id); if (i >= 0) window.__db[i] = JSON.parse(JSON.stringify(row)); else window.__db.push(JSON.parse(JSON.stringify(row))); sessionStorage.setItem('__db', JSON.stringify(window.__db)); return Promise.resolve({ error: null }); },
        select() { return b; }, eq() { return b; }, is() { return b; }, order() { return b; },
        limit() { return Promise.resolve({ data: table === 'profiles' ? window.__profile : window.__db.filter(r => !r.finished_at).slice(-1), error: null }); },
      };
      return b;
    } }; } };
    const realFetch = window.fetch.bind(window);
    window.fetch = (u, init) => {
      if (!/formspree\.io/.test(String(u))) return realFetch(u, init);
      if (/xqpbjjjl/.test(String(u))) { window.__fb.push(JSON.parse(init.body)); return Promise.resolve(new Response('{}', { status: window.__fbFail ? 500 : 200 })); }
      window.__mail.push(JSON.parse(init.body));
      return Promise.resolve(new Response('{}', { status: window.__mailFail ? 500 : 200 }));
    };
  });
  await page.goto(BASE + '/portal/venuechecklist/index.html');
  await page.waitForSelector('#runSchool');

  let r = await page.evaluate(() => ({
    schools: [...document.querySelectorAll('#runSchool option')].map(o => o.textContent),
    name: document.querySelector('.run-field:nth-child(2) .run-value').textContent,
    html: document.getElementById('runApp').innerHTML.includes('<b>Lee</b>'),
  }));
  check('dropdown lists the schools, starting with a prompt, in name order', r.schools[0].startsWith('Choose') && r.schools.includes("St Hilda's Anglican School for Girls") && r.schools.includes('Northshore Christian Grammar School') && r.schools.length === 15, r.schools);
  check('name fills in from the login and is shown as plain text', r.name === 'Sam <b>Lee</b>' && !r.html, r);

  r = await page.evaluate(() => ({ text: document.querySelector('.run-welcome').textContent, call: document.getElementById('callMitchel').getAttribute('href'), sms: document.getElementById('textMitchel').getAttribute('href'), above: document.querySelector('.run-welcome').compareDocumentPosition(document.getElementById('sop-venue')) & Node.DOCUMENT_POSITION_FOLLOWING }));
  check('a kind note above the checklist says to follow the email if it differs', /sent to you by email/.test(r.text) && /follow your email/.test(r.text) && !!r.above, r);
  const fill = await page.evaluate(() => { const box = document.querySelector('.run-welcome'), p = box.querySelector('p'); const cs = getComputedStyle(box); return Math.round(box.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - p.getBoundingClientRect().width); });
  check('the note text fills the width of its box, with no empty strip on the right', fill <= 1, fill);
  check('Call and Text buttons reach Mitchel', r.call === 'tel:+61429660186' && r.sms === 'sms:+61429660186', r);
  await page.locator('[data-run=start]').click();
  check('starting without a school asks for one', /choose your school/i.test(await page.locator('#runStartNote').textContent()) && !(await page.locator('.phase').count()));
  await page.selectOption('#runSchool', 'Wesley College');
  await page.locator('[data-run=start]').click();
  const today = await page.evaluate(() => localDate(new Date()));
  await page.waitForFunction(() => window.__db.length === 1);
  r = await page.evaluate(() => ({ phases: [...document.querySelectorAll('.phase-title')].map(e => e.textContent), states: [...document.querySelectorAll('.phase-state')].map(e => e.textContent), meta: document.getElementById('run-meta').textContent, row: window.__db[0] }));
  check('four phases show; the first is open and the rest are locked', r.phases.join() === 'Shift Start,Pre Show,During Show,Packdown & Reset' && r.states[1] === 'Locked' && r.states[3] === 'Locked' && await page.locator('.phase.is-open').count() === 1, r);
  check('the run is saved with school, name, date and start time', r.row && r.row.school === 'Wesley College' && r.row.user_name === 'Sam <b>Lee</b>' && r.row.event_date === today && !!r.row.started_at, r.row);

  // phase 1: tick one item, complete with confirmation, email goes out
  await page.locator('.phase[data-phase="0"] .checklist-item').first().click();
  await page.locator('[data-run=complete][data-i="0"]').click();
  await page.waitForFunction(() => window.__mail.length === 1);
  r = await page.evaluate(() => ({ mail: window.__mail[0], open: [...document.querySelectorAll('.phase')].map(p => p.classList.contains('is-open')), done: document.querySelector('.phase[data-phase="0"]').classList.contains('is-complete'), dialogs: 0 }));
  check('completing a phase asks about unticked items', dialogs.some(d => /not ticked/.test(d)), dialogs);
  check('the email names the person, school, phase and what was missed', /Sam <b>Lee<\/b> completed "Shift Start" at Wesley College/.test(r.mail._subject) && /Items ticked: 1 of 25/.test(r.mail.message) && /NOT ticked/.test(r.mail.message) && /Phases still to do: Pre Show/.test(r.mail.message), r.mail);
  check('the phase is marked complete and the next one opens', r.done && r.open.join() === 'false,true,false,false', r.open);

  r = await page.evaluate(() => ({ state: document.querySelector('.phase[data-phase="0"] .phase-state').textContent, edit: (document.querySelector('.phase[data-phase="0"] .phase-edit') || {}).textContent, other: document.querySelectorAll('.phase:not(.is-complete) .phase-edit').length }));
  check('a finished phase says "Completed at" the time and has a grey Edit bubble; others do not', /^Completed at \d{1,2}:\d{2}\s?[ap]m$/i.test(r.state) && r.edit === 'Edit' && r.other === 0, r);

  // go back and edit a finished phase
  await page.locator('[data-run=toggle][data-i="0"]').click();
  await page.locator('.phase[data-phase="0"] .checklist-item').nth(1).click();
  await page.waitForFunction(() => ((window.__db[0].state.ticks[0] || []).filter(Boolean).length === 2));
  r = await page.evaluate(() => ({ t: window.__db[0].state.ticks[0].filter(Boolean).length, done: document.querySelector('.phase[data-phase="0"]').classList.contains('is-complete') }));
  check('a finished phase can be reopened and edited', r.t === 2 && r.done, r);

  // skip ahead from phase 2 (phase 3 locked)
  check('phase 3 is still locked', await page.locator('.phase[data-phase="2"].is-locked').count() === 1);
  await page.locator('[data-phase="2"] .phase-head').click();
  await page.locator('[data-run=skip][data-i="2"]').click();
  r = await page.evaluate(() => ({ locked: document.querySelector('.phase[data-phase="2"]').classList.contains('is-locked'), open: document.querySelector('.phase[data-phase="2"]').classList.contains('is-open') }));
  check('skipping ahead opens a later phase without finishing the one before', !r.locked && r.open, r);
  await page.locator('[data-run=complete][data-i="2"]').click();
  await page.waitForFunction(() => window.__mail.length === 2);
  check('the email for a skipped-ahead phase lists what was left out', /Earlier phases not completed yet: Pre Show/.test(await page.evaluate(() => window.__mail[1].message)));

  // email failure is shown and can be retried
  await page.evaluate(() => { window.__mailFail = true; });
  await page.locator('[data-phase="1"] .phase-head').click();
  await page.locator('[data-run=complete][data-i="1"]').click();
  await page.waitForSelector('.run-banner.warn');
  await page.evaluate(() => { window.__mailFail = false; });
  await page.locator('[data-run=retry]').click();
  await page.waitForFunction(() => !document.querySelector('.run-banner.warn'));
  check('a failed email shows a warning and can be resent', true);

  // finish the last phase, then mark the event complete
  await page.locator('[data-phase="3"] .phase-head').click();
  await page.locator('[data-run=complete][data-i="3"]').click();
  await page.waitForSelector('.run-banner.ok');
  check('when every phase is done it tells them to mark the event complete', /Mark event as complete/i.test(await page.locator('.run-banner.ok').textContent()) && await page.evaluate(() => !window.__db[0].finished_at));
  const btns = await page.locator('#runApp .run-actions button').allTextContents();
  check('Mark Event as Complete sits to the left of Start a new checklist', btns.join('|') === 'Mark Event as Complete|Start a new checklist', btns);
  const green = await page.locator('[data-run=finish]').evaluate(e => getComputedStyle(e).backgroundColor);
  check('Mark Event as Complete is green', green === 'rgb(74, 174, 116)', green);
  await page.locator('[data-run=finish]').click();
  await page.waitForFunction(() => window.__db[0].finished_at && window.__mail.some(m => /marked the event complete/.test(m._subject)));
  r = await page.evaluate(() => ({ mail: window.__mail[window.__mail.length - 1], banner: document.querySelector('.run-banner.ok').textContent, school: !!document.getElementById('runSchool'), phases: document.querySelectorAll('.phase').length, oldLocal: localStorage.getItem('ue-run-user_TEST1234567890') }));
  check('marking the event complete emails a summary', /Sam <b>Lee<\/b> marked the event complete at Wesley College/.test(r.mail._subject) && /Packdown & Reset: completed/.test(r.mail.message), r.mail);
  check('and a new blank form starts straight away, with a thank you', r.school && r.phases === 0 && /marked complete at/.test(r.banner) && /new checklist is ready/.test(r.banner) && !r.oldLocal, r);

  // a finished run is not offered again; an unfinished one is picked up after a reload
  await page.reload();
  await page.waitForSelector('#runSchool');
  await page.selectOption('#runSchool', "St Hilda's Anglican School for Girls");
  await page.locator('[data-run=start]').click();
  await page.locator('.phase[data-phase="0"] .checklist-item').first().click();
  await page.waitForFunction(() => window.__db.length === 2 && (window.__db[1].state.ticks[0] || []).some(Boolean));
  await page.reload();
  await page.waitForSelector('.phase');
  r = await page.evaluate(() => ({ school: document.querySelector('.run-school-btn span').textContent, ticked: document.querySelectorAll('.phase[data-phase="0"] .checklist-item.checked').length }));
  check('an unfinished checklist is still there after a reload, with its ticks', r.school === "St Hilda's Anglican School for Girls" && r.ticked === 1, r);
  // on a different phone: nothing saved on the device, so it comes back from the database
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.waitForSelector('.phase');
  r = await page.evaluate(() => ({ school: document.querySelector('.run-school-btn span').textContent, ticked: document.querySelectorAll('.phase[data-phase="0"] .checklist-item.checked').length }));
  check('it also comes back from the database when the device has nothing saved', r.school === "St Hilda's Anglican School for Girls" && r.ticked === 1, r);

  // a login that only has a first name uses the full name from the crew profile
  await page.unroute('https://clerk.urbanecho.com.au/**');
  await page.route('https://clerk.urbanecho.com.au/**', r => r.fulfill({ contentType: 'application/javascript', headers: { 'access-control-allow-origin': '*' },
    body: "window.Clerk={load:async()=>{},session:{getToken:async()=>'tok'},user:{id:'user_OTHER1234567890',firstName:'Pat',emailAddresses:[{emailAddress:'pat@example.com'}],publicMetadata:{}}};" }));
  await page.addInitScript(() => { window.__profile = [{ first_name: 'Pat', last_name: "O'Brien" }]; });
  await page.evaluate(() => sessionStorage.clear());
  await page.goto(BASE + '/portal/venuechecklist/index.html');
  await page.waitForSelector('#runSchool');
  check('a first-name-only login uses the full name from the crew profile, with normal capitals', (await page.locator('.run-field:nth-child(2) .run-value').textContent()) === "Pat O'Brien");

  r = await page.evaluate(() => [niceName('mitchel tinsley'), niceName('MITCHEL TINSLEY'), niceName("pat o'brien"), niceName('Anne-Marie McDonald')]);
  check('all-lower or all-caps names are tidied; mixed-case names are left alone', r.join('|') === "Mitchel Tinsley|Mitchel Tinsley|Pat O'Brien|Anne-Marie McDonald", r);
  // finishing early asks first and says what was not done
  await page.evaluate(() => sessionStorage.clear());
  await page.goto(BASE + '/portal/venuechecklist/index.html');
  await page.waitForSelector('#runSchool');
  await page.selectOption('#runSchool', 'Hale School'); await page.locator('[data-run=start]').click();
  const before = dialogs.length;
  await page.locator('[data-run=finish]').click();
  await page.waitForFunction(() => window.__mail.some(m => /marked the event complete at Hale School/.test(m._subject)));
  check('marking complete early asks first, and the email says which phases were not completed', /4 phases are not completed/.test(dialogs[before]) && /Shift Start: NOT completed/.test(await page.evaluate(() => window.__mail[window.__mail.length - 1].message)), dialogs.slice(before));

  // the email fails when the event is finished: the new form is still offered, with a way to resend
  await page.selectOption('#runSchool', 'Hale School'); await page.locator('[data-run=start]').click();
  await page.evaluate(() => { window.__mailFail = true; });
  await page.locator('[data-run=finish]').click();
  await page.waitForSelector('.run-banner.warn');
  check('if the finish email fails, the new form is still there with a resend option', await page.locator('#runSchool').count() === 1 && await page.locator('[data-run=retry]').count() === 1);
  await page.evaluate(() => { window.__mailFail = false; });
  const mailsBefore = await page.evaluate(() => window.__mail.length);
  await page.locator('[data-run=retry]').click();
  await page.waitForFunction(() => !document.querySelector('.run-banner.warn'));
  check('resending the finish email works', await page.evaluate(n => window.__mail.length === n + 1, mailsBefore));

  // clicking the school on a filled-in form offers a new form, after a warning
  await page.evaluate(() => sessionStorage.clear());
  await page.goto(BASE + '/portal/venuechecklist/index.html');
  await page.waitForSelector('#runSchool');
  await page.selectOption('#runSchool', 'Carey Baptist College'); await page.locator('[data-run=start]').click();
  await page.locator('.phase[data-phase="0"] .checklist-item').first().click();
  const d0 = dialogs.length;
  await page.locator('[data-run=switch]').click();
  await page.waitForSelector('#runSchool');
  check('clicking the school on a filled-in form warns, then offers a new form', /already filled in/.test(dialogs[d0] || '') && await page.locator('.phase').count() === 0, dialogs.slice(d0));
  check('the old form is still saved', await page.evaluate(() => window.__db.some(x => x.school === 'Carey Baptist College')));

  // form feedback
  await page.locator('#fbToggle').click();
  check('the feedback card can be minimised to just its heading', await page.locator('#fbBody').isHidden() && (await page.locator('#fbToggleLabel').textContent()) === 'Open' && (await page.locator('#fbToggle').getAttribute('aria-expanded')) === 'false');
  await page.reload(); await page.waitForSelector('#runApp .run-fields');
  check('it stays minimised after a reload', await page.locator('#fbBody').isHidden());
  await page.locator('#fbToggle').click();
  check('and opens again', await page.locator('#fbBody').isVisible());
  check('the feedback form starts closed', await page.locator('#fbForm').isHidden());
  await page.locator('#fbOpen').click();
  check('Form feedback opens a form with the name filled in', (await page.locator('#fbName').inputValue()) === "Pat O'Brien");
  await page.locator('#fbSend').click();
  check('an empty comment is not sent', /write a comment/.test(await page.locator('#fbStatus').textContent()) && await page.evaluate(() => window.__fb.length === 0));
  await page.locator('#fbComment').fill('The Pre Show list is missing the foyer lights.');
  await page.evaluate(() => { window.__fbFail = true; });
  await page.locator('#fbSend').click();
  await page.waitForFunction(() => /did not send/.test(document.getElementById('fbStatus').textContent));
  check('a failed send keeps the comment and says so', (await page.locator('#fbComment').inputValue()).length > 0);
  await page.evaluate(() => { window.__fbFail = false; });
  await page.locator('#fbSend').click();
  await page.waitForFunction(() => /Thank you/.test(document.getElementById('fbStatus').textContent));
  r = await page.evaluate(() => ({ fb: window.__fb[window.__fb.length - 1], mailsToChecklist: window.__mail.length }));
  check('feedback goes to its own form with the name and comment', r.fb.name === "Pat O'Brien" && r.fb.comment === 'The Pre Show list is missing the foyer lights.' && /feedback/i.test(r.fb._subject), r);

  check('no uncaught page errors', errors.length === 0, errors);
  await browser.close();
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
