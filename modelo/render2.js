const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const posts = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const uri = f => 'data:image/' + (f.endsWith('.png')?'png':'jpeg') + ';base64,' + fs.readFileSync(f).toString('base64');
const FONTS = `<link href="https://fonts.googleapis.com/css2?family=Poppins:wght@300;400;700&family=EB+Garamond:ital,wght@0,400;0,500;1,400&family=Josefin+Sans:wght@200;300;600&display=swap" rel="stylesheet">`;
const ICON_BOOK = `<svg width="72" height="60" viewBox="0 0 72 60" fill="none" stroke="#fff" stroke-width="2.2"><path d="M36 12C28 6 16 5 5 7v44c11-2 23-1 31 5 8-6 20-7 31-5V7C56 5 44 6 36 12Z"/><path d="M36 12v44"/><path d="M11 13c7-1 15 0 20 3M11 21c7-1 15 0 20 3M41 16c5-3 13-4 20-3M41 24c5-3 13-4 20-3"/></svg>`;
const ICONS = `<svg width="54" height="48" viewBox="0 0 24 22"><path fill="#ff3040" d="M12 21s-8.5-5.3-10.6-10C-.3 7.3 1.9 2 6.6 2c2.4 0 4 1.3 5.4 3.1C13.4 3.3 15 2 17.4 2c4.7 0 6.9 5.3 5.2 9C20.5 15.7 12 21 12 21Z"/></svg>
<svg width="50" height="50" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2"><path d="M20.7 16.4A10 10 0 1 0 17 20.3L22 22Z"/></svg>
<svg width="46" height="46" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linejoin="round"><path d="M22 3 9.2 10.1M22 3 2 3l7.2 7.1 3.6 11.4Z"/></svg>`;
let CUR={};
const css = (w,h,bg,pos) => `*{margin:0;box-sizing:border-box}body{width:${w}px;height:${h}px;overflow:hidden;position:relative;color:#fff;background:#000}
.bgi{position:absolute;inset:0;background:url('${bg}') ${CUR.pos||pos||'center'}/${CUR.zoom?CUR.zoom+'%':'cover'} no-repeat;transform:${CUR.flip?'scaleX(-1)':'none'};filter:${CUR.filter||'none'}}`;
const T = {
 card: (p,w,h) => { const top=(h-1086)/2; return `<style>${css(w,h,uri(p.bg),p.pos)}
 .shade{position:absolute;inset:0;background:rgba(20,10,4,.42)}
 .card{position:absolute;left:108px;right:108px;top:${top}px;height:1086px;border:2.5px solid rgba(255,255,255,.92);border-radius:56px;font-family:Poppins}
 .head{position:absolute;top:128px;left:112px;right:112px;display:flex;align-items:center;gap:36px}
 .av{width:128px;height:128px;border-radius:50%;background:url('${uri('bg/avatar.png')}') center/cover}
 .nm{font-weight:700;font-size:33px}.hd{font-weight:300;font-size:28px;opacity:.85}
 .dots{margin-left:auto;font-size:40px;letter-spacing:4px;font-weight:700;margin-top:-30px}
 .txt{position:absolute;top:470px;left:120px;right:120px;text-align:center;font-size:${p.size||43}px;line-height:1.4;text-shadow:0 2px 10px rgba(0,0,0,.4)}
 .ref{display:block;margin-top:22px;font-size:26px;font-weight:300;letter-spacing:3px;opacity:.85}
 .ic{position:absolute;bottom:150px;left:0;right:0;display:flex;justify-content:center;gap:26px;align-items:center}</style>
 <div class="shade"></div><div class="card"><div class="head"><div class="av"></div><div><div class="nm">Versículos Amém</div><div class="hd">@versiculosamem33</div></div><div class="dots">•••</div></div>
 <div class="txt">${p.verse}<span class="ref">${p.ref.toUpperCase()}</span></div><div class="ic">${ICONS}</div></div>`; },
 classic: (p,w,h) => `<style>${css(w,h,uri(p.bg),p.pos||'center top')}
 .g{position:absolute;inset:0;background:linear-gradient(180deg,transparent 0%,transparent 42%,rgba(8,6,6,.85) 58%,#07060a 72%)}
 .b{position:absolute;left:90px;right:90px;bottom:${h>1400?260:110}px;text-align:center;font-family:'EB Garamond',serif}
 .v{font-size:${p.size||64}px;line-height:1.22;color:#f6eedd}
 .l{width:160px;height:3px;background:#d6a64a;margin:52px auto 44px}
 .r{font-size:40px;color:#d6a64a;letter-spacing:2px}.br{margin-top:40px;font-style:italic;font-size:36px;color:#b9b2a5}</style>
 <div class="g"></div><div class="b"><div class="v">${p.verse}</div><div class="l"></div><div class="r">${p.ref}</div><div class="br">Versículos Amém</div></div>`,
 minimal: (p,w,h) => { const [book,num]=p.ref.split(/ (?=\d)/); return `<style>${css(w,h,uri(p.bg),p.pos)}
 .s{position:absolute;inset:0;background:rgba(0,0,0,.18)}
 .c{position:absolute;left:0;right:0;top:50%;transform:translateY(-50%);display:flex;flex-direction:column;align-items:center;font-family:'Josefin Sans'}
 .vl{width:2px;height:84px;background:#fff;margin:14px 0}
 .t{font-weight:300;font-size:${p.size||70}px;line-height:1.28;text-transform:uppercase;text-align:center;max-width:${w-200}px;letter-spacing:1px;text-shadow:0 2px 14px rgba(0,0,0,.35);margin:18px 0}
 .r{border-top:1.5px solid rgba(255,255,255,.85);border-bottom:1.5px solid rgba(255,255,255,.85);padding:20px 30px 14px;font-size:27px;letter-spacing:7px;font-weight:300;text-transform:uppercase}
 .r b{font-weight:600}</style>
 <div class="s"></div><div class="c">${ICON_BOOK}<div class="vl"></div><div class="t">${p.verse}</div><div class="vl" style="margin-bottom:0"></div><div class="r">${book} <b>${num}</b></div></div>`; },
};
(async () => {
  const b = await chromium.launch();
  for (const p of posts) { CUR=p; for (const [fmt,w,h] of [['feed',1080,1350],['story',1080,1920]]) {
    const pg = await b.newPage({ viewport: { width: w, height: h } });
    await pg.setContent(`<!doctype html><html><head><meta charset="utf-8">${FONTS}</head><body><div class="bgi"></div>${T[p.style](p,w,h)}</body></html>`, { waitUntil: 'networkidle' });
    await pg.evaluate(() => document.fonts.ready);
    await pg.screenshot({ path: `posts/${p.id}-${fmt}.jpg`, type: 'jpeg', quality: 92 });
    await pg.close();
  } }
  await b.close();
})();
