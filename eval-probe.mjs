import { createWebcmdRunner } from './src/portal/webcmd.js';
const w = createWebcmdRunner({ session: 'envoy' });
const inner = "(()=>{try{var p=JSON.parse(localStorage.getItem('userAddresses'));var l=(p&&p.state&&p.state.usersAddresses)||[];var up=JSON.parse(localStorage.getItem('user-position')||'null');var s=up?(typeof up.value==='string'?JSON.parse(up.value).state:up.state):null;var a=s?s.userPosition:null;return JSON.stringify({active:a?a.googleFormattedAddress:null,saved:l.map(function(x){return x.googleFormattedAddress;})});}catch(e){return JSON.stringify({error:String(e)});}})()";
const b64 = Buffer.from(inner, 'utf8').toString('base64');
const script = `eval(atob('${b64}'))`;
try {
  const out = await w.browser(['eval', script]);
  console.log('RAW OUTPUT:\n' + out);
} catch (e) {
  console.log('ERR: ' + e.message);
}
