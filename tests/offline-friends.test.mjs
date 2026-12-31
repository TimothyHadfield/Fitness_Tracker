// Home with no signal, for a signed-in person with no friends yet — 2026-12-31.
//   node tests/offline-friends.test.mjs      (FT_JS=<folder>/ = another copy of js/)
// It said "Friends need an account · Set up account" to somebody who has one:
// the friends list does not exist yet, and with no signal that read is refused.
import { cloud, open, ok, done } from './fake-cloud.mjs';

cloud.uid = 'ann';
cloud.data.ann = { settings: [{ id: 'settings', displayName: 'Ann', sharedTiersCleared: true }] };
const S = await open();
await S.auth.state();
cloud.noSignal = true;
const st = await S.social.state().catch((err) => ({ available: false, err }));
ok(st.available === true && st.connections.length === 0, `no signal, no friends yet: still signed in, an empty list (${st.err ? st.err.message : 'ok'})`);
let refused = false;
await S.social.addConnection('bob', 'Bob').catch(() => { refused = true; });
ok(refused && !cloud.graph.ann, 'a CHANGE to the list is still refused then: it would be made on an old copy');
cloud.noSignal = false;
await S.social.addConnection('bob', 'Bob');
ok(cloud.graph.ann && cloud.graph.ann.connections.length === 1, 'and goes through once the signal is back');
done();
