import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RegionSource, type Region } from '../src/pack/catalog';
import { InstalledRegions, regionStorageKey, toNetwork, type DeviceStorage } from '../src/pack/installed';
import { FieldLog, forRegion } from '../src/field/observations';
import { profiles } from '../src/rules/passability';
import { begin, preview, relocate, resume } from '../src/journey/session';
import { locate } from '../src/locate/project';
import type { RouteResult } from '../src/journey/route';

class MemoryStorage implements DeviceStorage {
  private readonly data = new Map<string, string>();
  failWrites = false;

  async getItem(key: string) { return this.data.get(key) ?? null; }
  async setItem(key: string, value: string) {
    if (this.failWrites) throw new Error('write failed');
    this.data.set(key, value);
  }
  async removeItem(key: string) { this.data.delete(key); }
}

const at = Date.UTC(2025, 5, 16, 10);
const wheelchair = profiles[0]!;
const gentle = profiles[1]!;
const walker = profiles[2]!;

async function setup() {
  const storage = new MemoryStorage();
  const store = new InstalledRegions(storage);
  const [region] = await store.download(new RegionSource(), 'riverside');
  assert.ok(region);
  return { storage, store, region, network: toNetwork(region), field: new FieldLog(storage) };
}

function steps(result: RouteResult): string[] {
  assert.equal(result.kind, 'route');
  return result.legs.map(leg => leg.arc.edge.id + '/' + leg.arc.direction);
}

test('a download survives reopening and a failed replacement preserves the saved area', async () => {
  const { storage, store, region } = await setup();
  const reopened = new InstalledRegions(storage);
  assert.deepEqual(await reopened.read(), [region]);
  await assert.rejects(() => store.download({ fetch: async () => ({ ...region, id: 'other' }) }, region.id));
  const newer = { ...region, revision: 2 };
  storage.failWrites = true;
  await assert.rejects(() => store.download({ fetch: async () => newer }, region.id), /write failed/);
  assert.deepEqual(await reopened.read(), [region]);
  storage.failWrites = false;
  await store.download({ fetch: async () => newer }, region.id);
  await assert.rejects(() => store.download(new RegionSource(), region.id), /newer revision/);
  assert.deepEqual(await store.remove(region.id), []);
});

test('invalid disconnected geometry is rejected on install and on reopen', async () => {
  const { storage, store, region } = await setup();
  const broken: Region = { ...region, segments: region.segments.map(edge => ({ ...edge, to: 'absent' })) };
  await assert.rejects(() => store.download({ fetch: async () => broken }, region.id), /segment/);
  assert.deepEqual(await store.read(), [region]);
  await storage.setItem(regionStorageKey, JSON.stringify({ schema: 1, regions: [broken] }));
  await assert.rejects(() => store.read(), /segment/);
});

test('profiles select accessible routes and the ramp cannot be used in reverse', async () => {
  const { region, network } = await setup();
  const normal = preview(region, network, 'station', 'library', wheelchair, [], at);
  assert.deepEqual(steps(normal), ['platform/forward', 'ramp/forward', 'library-walk/forward']);
  assert.equal(normal.kind === 'route' && normal.metres, 109);
  assert.deepEqual(steps(preview(region, network, 'station', 'library', gentle, [], at)),
    ['meadow-walk/forward', 'greenway/forward', 'crossing/forward']);
  assert.deepEqual(steps(preview(region, network, 'library', 'station', wheelchair, [], at)),
    ['crossing/reverse', 'greenway/reverse', 'meadow-walk/reverse']);
  const physicalBreak = preview(region, network, 'stairs', 'library', walker, [], at);
  assert.ok(!steps(physicalBreak).includes('canal-break/forward'));
});

test('offline ramp closure stops at the same interior position without a reverse shortcut', async () => {
  const { region, network, field, storage } = await setup();
  const result = preview(region, network, 'station', 'library', wheelchair, [], at);
  assert.equal(result.kind, 'route');
  const active = relocate(network, begin(result), { x: 54, y: 75.5, accuracy: 3 });
  assert.deepEqual(active.position, { kind: 'segment', edgeId: 'ramp', fraction: 0.5 });
  const before = resume(region, network, active, wheelchair, [], at);
  assert.deepEqual(steps(before), ['ramp/forward', 'library-walk/forward']);
  assert.equal(before.kind === 'route' && before.metres, 60.5);
  await field.add(region, { edgeId: 'ramp', note: 'Barrier', startsAt: at, endsAt: at + 900_000 });
  const records = await new FieldLog(storage).read();
  const stopped = resume(region, network, active, wheelchair, records, at);
  assert.equal(stopped.kind, 'unavailable');
  assert.equal(stopped.cause, 'blocked-position');
  assert.deepEqual(stopped.blocked.map(row => [row.arc.direction, row.reasons[0]?.message]), [['forward', 'Barrier']]);
  const upper = relocate(network, active, { x: 70, y: 63, accuracy: 3 });
  assert.deepEqual(steps(resume(region, network, upper, wheelchair, records, at)), ['library-walk/forward']);
  assert.deepEqual(steps(resume(region, network, active, wheelchair, records, at + 900_000)),
    ['ramp/forward', 'library-walk/forward']);
});

test('observation boundaries, withdrawal, and area revision scope agree in route planning', async () => {
  const { region, network, field } = await setup();
  const records = await field.add(region, { edgeId: 'ramp', note: 'Curb works', startsAt: at, endsAt: at + 1 });
  assert.equal(forRegion(records, { ...region, revision: region.revision + 1 }).length, 0);
  const choose = (time: number) => steps(preview(region, network, 'station', 'library', wheelchair, records, time));
  assert.ok(choose(at).includes('crossing/forward'));
  assert.ok(choose(at - 1).includes('ramp/forward'));
  assert.ok(choose(at + 1).includes('ramp/forward'));
  assert.deepEqual(await field.withdraw(records[0]!.id), []);
});

test('a lost fix suspends guidance and a valid new fix starts from its measured position', async () => {
  const { region, network } = await setup();
  const initial = preview(region, network, 'station', 'library', wheelchair, [], at);
  assert.equal(initial.kind, 'route');
  const lost = relocate(network, begin(initial), { x: 54, y: 75.5, accuracy: 90 });
  assert.equal(lost.position.kind, 'lost');
  assert.equal(resume(region, network, lost, wheelchair, [], at).kind, 'unavailable');
  const fixed = relocate(network, lost, { x: 70, y: 63, accuracy: 3 });
  assert.deepEqual(steps(resume(region, network, fixed, wheelchair, [], at)), ['library-walk/forward']);
  assert.equal(locate(network, { x: -100, y: -100, accuracy: 3 }).kind, 'lost');
});
