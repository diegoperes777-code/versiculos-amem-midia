const { chromium } = require('playwright');
const path = require('path');
const [,, html, out, fps, dur, times] = process.argv;
(async () => {
  const b = await chromium.launch();
  const pg = await b.newPage({ viewport: { width: 1080, height: 1920 } });
  await pg.goto('file://' + path.resolve(html), { waitUntil: 'networkidle' });
  await pg.evaluate(() => document.fonts.ready);
  const list = times ? times.split(',').map(Number) : [...Array(Math.round(fps * dur)).keys()].map(i => i / fps);
  for (let i = 0; i < list.length; i++) {
    await pg.evaluate(t => render(t), list[i]);
    await pg.screenshot({ path: `${out}/f${String(i).padStart(4, '0')}.jpg`, type: 'jpeg', quality: 90 });
  }
  await b.close();
})();
