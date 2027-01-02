import assert from 'node:assert/strict';
import { genuiPage, offlinePage, parsePageEvent } from '../app/genui-page.ts';
assert.equal(parsePageEvent('{"token":"other","action":"save","data":{}}', 'secret'), null);
assert.equal(parsePageEvent('{"token":"secret","action":"../shell","data":{}}', 'secret'), null);
assert.equal(parsePageEvent('{', 'secret'), null);
assert.equal(parsePageEvent('x'.repeat(32769), 'secret'), null);
assert.deepEqual(parsePageEvent('{"token":"secret","action":"save","data":{"n":2}}', 'secret'), {kind:'submission',value:{action:'save',data:{n:2}}});
assert.deepEqual(parsePageEvent('{"token":"secret","error":"Script failed"}', 'secret'), {kind:'error',message:'Script failed'});
const html = genuiPage('</script><script>parent.attack()</script>', {text:'</script>'}, 'secret');
assert.equal((html.match(/<script>/g) ?? []).length, 1);
assert.ok(html.includes('sandbox="allow-scripts"'));
assert.ok(!html.includes('allow-same-origin'));
assert.ok(html.includes("connect-src 'none'"));
const frame = {};
const outer = genuiPage('<p>Test</p>', {}, 'secret').match(/<script>([\s\S]*)<\/script>/)[1];
new Function('document', 'window', outer)({getElementById:()=>frame}, {addEventListener(){}});
const child = { addEventListener() {} };
let sent;
new Function('window', 'parent', frame.srcdoc.match(/<script>([\s\S]*)<\/script>/)[1])(
  child, { postMessage(message) { sent = message; } },
);
assert.equal(child.tidepool, child.jelli);
child.tidepool.submit('save', {n: 2});
assert.deepEqual(sent, {kind: 'jelli-submit', action: 'save', data: {n: 2}});
const refusedFrame = {};
let refusal;
new Function('document', 'window', 'RTCPeerConnection', outer)(
  {getElementById:()=>refusedFrame},
  {addEventListener(){},nsh:{postMessage(raw){refusal=JSON.parse(raw);}}},
  class { close(){} },
);
assert.equal(refusedFrame.srcdoc, undefined);
assert.equal(typeof refusal.error, 'string');
console.log('GenUI envelope and HTML embedding checks passed');

const state = { text: '</script><script>oops()</script>' };
const offline = offlinePage('<p>Local</p>', state);
assert.match(offline, /无法提交到原会话/);
assert.ok(!offline.includes('window.nsh'));
assert.ok(!offline.includes('postMessage'));
assert.equal((offline.match(/<script>/g) ?? []).length, 1);
for (const tag of ['<meta http-equiv=', '<iframe ']) {
  assert.equal(offline.split(tag)[1].split('>')[0], html.split(tag)[1].split('>')[0]);
}
const localFrame = {};
new Function('document', offline.match(/<script>([\s\S]*)<\/script>/)[1])({getElementById:()=>localFrame});
const local = {};
new Function('window', localFrame.srcdoc.match(/<script>([\s\S]*)<\/script>/)[1])(local);
assert.deepEqual(local.jelli.state, state);
assert.equal(local.tidepool, local.jelli);
assert.equal(local.jelli.submit('save', {}), undefined);
assert.ok(localFrame.srcdoc.endsWith('<p>Local</p>'));
