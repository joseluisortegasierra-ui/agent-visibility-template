// kit web URL [--foto out.png] [--enlaces] [--pasos steps.json]
// Real Chromium: runs the page's JavaScript and prints its visible text.
// steps.json: [{"click":"text"},{"fill":["label","value"]},{"wait":2000}]
const { chromium } = require('playwright');
const fs = require('fs');
(async () => {
  const a = process.argv.slice(2), opt = n => { const i = a.indexOf(n); return i < 0 ? null : a[i + 1]; };
  const url = a[0];
  if (!/^https?:\/\//.test(url || '')) { console.error('Falta una dirección http(s).'); process.exit(2); }
  const b = await chromium.launch();
  try {
    const p = await b.newPage({ locale: 'es-ES', timezoneId: 'Europe/Madrid', viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 });
    p.setDefaultTimeout(15000);
    const r = await p.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await p.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
    for (const s of opt('--pasos') ? JSON.parse(fs.readFileSync(opt('--pasos'), 'utf8')) : []) {
      if (s.click) await p.getByText(s.click, { exact: false }).first().click();
      if (s.fill) await p.getByLabel(s.fill[0]).first().fill(s.fill[1]);
      if (s.wait) await p.waitForTimeout(s.wait);
      await p.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
    }
    console.log(`${r ? r.status() : '?'} · ${await p.title()} · ${p.url()}\n`);
    console.log((await p.innerText('body')).replace(/\n{3,}/g, '\n\n').trim());
    if (a.includes('--enlaces')) {
      const l = await p.$$eval('a[href]', x => x.map(e => `${(e.innerText || e.title || '').trim().replace(/\s+/g, ' ').slice(0, 90)} -> ${e.href}`));
      console.log('\nENLACES\n' + [...new Set(l)].join('\n'));
    }
    if (opt('--foto')) { await p.screenshot({ path: opt('--foto'), fullPage: true }); console.log('\nfoto: ' + opt('--foto')); }
  } finally { await b.close(); }
})().catch(e => { console.error('No se pudo abrir:', e.message.split('\n')[0]); process.exit(1); });
