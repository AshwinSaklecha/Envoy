/**
 * Empty the Zepto cart so a demo recording starts from a clean basket.
 * The adapter has no clear-cart command, so this drives the real UI: each
 * product page exposes a "Decrease quantity by one" control once the item is
 * in the cart.
 */
import { createWebcmdRunner } from '../src/portal/webcmd.js';
import { cartTotals, readCart } from '../src/portal/zepto.js';

const webcmd = createWebcmdRunner({ session: 'envoy' });

const DECREASE = `(function(){
  var clean=function(v){return (v==null?'':String(v)).replace(/\\s+/g,' ').trim();};
  var btns=Array.from(document.querySelectorAll('button,[role="button"]'));
  var dec=btns.filter(function(b){
    return /decrease quantity by one/i.test(clean(b.getAttribute('aria-label')||b.innerText||b.textContent));
  });
  if(!dec.length) return JSON.stringify({clicked:0});
  dec[0].click();
  return JSON.stringify({clicked:1});
})()`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function emptyProduct(url) {
  await webcmd.open(url);
  await sleep(4500);
  for (let i = 0; i < 8; i += 1) {
    let clicked = 0;
    try {
      const out = await webcmd.evalScript(DECREASE);
      clicked = Number(JSON.parse(out.trim() || '{}').clicked ?? 0);
    } catch (err) {
      console.log(`  eval retry (${err.message.slice(0, 60)})`);
      await sleep(1500);
      continue;
    }
    if (!clicked) break;
    console.log(`  decremented once`);
    await sleep(1400);
  }
}

const rows = await readCart(webcmd);
console.log('cart before:', JSON.stringify(cartTotals(rows)));

for (const row of rows) {
  const slug = String(row.title || '')
    .toLowerCase()
    .replace(/\|.*$/, '')
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  const url = `https://www.zepto.com/pn/${slug}/pvid/${row.product_id}`;
  console.log(`clearing ${row.title} (qty ${row.quantity})`);
  await emptyProduct(url);
}

await sleep(2500);
console.log('cart after:', JSON.stringify(cartTotals(await readCart(webcmd))));
