import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RegionSource } from '../src/pack/catalog';
import { InstalledRegions, toNetwork, type DeviceStorage } from '../src/pack/installed';
import { FieldLog } from '../src/field/observations';
import { DraftStore, draftStorageKey, markerAt, toObservationInput, type ReportDraft } from '../src/field/drafts';
import { locate, type Fix, type Position } from '../src/locate/project';
import { begin, preview, relocate, resume } from '../src/journey/session';
import { profiles } from '../src/rules/passability';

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
const rampMidpoint: Fix = { x: 54, y: 75.5, accuracy: 3 };
const upperLanding: Fix = { x: 70, y: 63, accuracy: 3 };
const lostFix: Fix = { x: 0, y: 0, accuracy: 90 };

async function setup() {
  const storage = new MemoryStorage();
  const store = new InstalledRegions(storage);
  const [region] = await store.download(new RegionSource(), 'riverside');
  assert.ok(region);
  return {
    storage, region, network: toNetwork(region),
    drafts: new DraftStore(storage), field: new FieldLog(storage),
  };
}

function positionOnRamp(
  region: Awaited<ReturnType<typeof setup>>['region'],
  network: Awaited<ReturnType<typeof setup>>['network'],
): Position {
  const result = preview(region, network, 'station', 'library', wheelchair, [], at);
  assert.equal(result.kind, 'route');
  return relocate(network, begin(result), rampMidpoint).position;
}

async function openDraft(
  drafts: DraftStore,
  region: Awaited<ReturnType<typeof setup>>['region'],
  position: Position,
  edgeHint?: string,
  input?: { note?: string; windowMinutes?: number },
): Promise<ReportDraft> {
  const list = await drafts.open(region, position, edgeHint, input);
  const draft = list[list.length - 1];
  assert.ok(draft);
  return draft;
}

test('opening a report snapshots the seen position as the immutable anchor', async () => {
  const { region, network, drafts } = await setup();
  const position = positionOnRamp(region, network);
  const draft = await openDraft(drafts, region, position, undefined, { note: 'Spill', windowMinutes: 15 });
  assert.deepEqual(draft.anchor, position);
  assert.deepEqual(draft.marker, { edgeId: 'ramp', fraction: 0.5 });
  assert.equal(draft.note, 'Spill');
});

test('later relocation and rerouting never rewrite the draft', async () => {
  const { storage, region, network, drafts } = await setup();
  const initial = positionOnRamp(region, network);
  const draft = await openDraft(drafts, region, initial, undefined, { note: 'Spill' });

  // The walk continues: a fresh fix and a recomputed route change only the guidance state.
  const route = preview(region, network, 'station', 'library', wheelchair, [], at);
  assert.equal(route.kind, 'route');
  const moved = relocate(network, begin(route), upperLanding);
  resume(region, network, moved, wheelchair, [], at);

  const reopened = await new DraftStore(storage).read();
  assert.deepEqual(reopened[0]!.anchor, initial);
  assert.deepEqual(reopened[0]!.marker, draft.marker);
  assert.equal(reopened[0]!.id, draft.id);
});

test('only an explicit marker change updates the segment and fraction; the anchor stays put', async () => {
  const { storage, region, network, drafts } = await setup();
  const initial = positionOnRamp(region, network);
  const draft = await openDraft(drafts, region, initial);

  const upper = locate(network, upperLanding);
  assert.equal(upper.kind, 'place');
  await drafts.reanchor(region, draft.id, upper, 'ramp');

  const updated = (await new DraftStore(storage).read())[0]!;
  assert.deepEqual(updated.anchor, initial, 'the original seen position is preserved');
  assert.deepEqual(updated.marker, { edgeId: 'ramp', fraction: 1 });
});

test('an unconfirmed location is rejected as a marker and the old marker survives', async () => {
  const { storage, region, network, drafts } = await setup();
  const initial = positionOnRamp(region, network);
  const draft = await openDraft(drafts, region, initial);

  const lost = locate(network, lostFix);
  assert.equal(lost.kind, 'lost');
  await assert.rejects(() => drafts.reanchor(region, draft.id, lost), /unconfirmed/);

  const unchanged = (await new DraftStore(storage).read())[0]!;
  assert.deepEqual(unchanged.marker, draft.marker);

  await assert.rejects(() => drafts.open(region, lost), /unconfirmed/);
});

test('a junction needs an explicit segment choice for both opening and reanchoring', async () => {
  const { region, network, drafts } = await setup();
  const junction = locate(network, upperLanding);
  assert.equal(junction.kind, 'place');

  await assert.rejects(() => drafts.open(region, junction), /Choose the segment/);
  const draft = await openDraft(drafts, region, junction, 'library-walk');
  assert.deepEqual(draft.marker, { edgeId: 'library-walk', fraction: 0 });

  await assert.rejects(() => drafts.reanchor(region, draft.id, junction, 'platform'), /does not meet/);
  const corner = locate(network, { x: 69, y: 28, accuracy: 3 });
  assert.equal(corner.kind, 'place');
  await assert.rejects(() => drafts.reanchor(region, draft.id, corner, 'ramp'), /does not meet/);
});

test('a failed save keeps the draft and its original anchor, and retry writes one record', async () => {
  const { storage, region, network, drafts, field } = await setup();
  const position = positionOnRamp(region, network);
  const draft = await openDraft(drafts, region, position, undefined, { note: 'Barrier', windowMinutes: 15 });

  storage.failWrites = true;
  await assert.rejects(() => field.add(region, toObservationInput(draft, at), draft.id), /write failed/);
  assert.deepEqual(await new FieldLog(storage).read(), []);
  const retained = (await new DraftStore(storage).read())[0]!;
  assert.deepEqual(retained.anchor, position);
  assert.equal(retained.id, draft.id);

  storage.failWrites = false;
  const firstSave = await field.add(region, toObservationInput(draft, at + 60_000), draft.id);
  const secondSave = await field.add(region, toObservationInput(draft, at + 60_000), draft.id);
  assert.equal(firstSave.length, 1);
  assert.equal(secondSave.length, 1);
  assert.deepEqual(secondSave, firstSave);
  assert.equal(secondSave[0]!.id, 'obs/' + draft.id);
  assert.equal(secondSave[0]!.edgeId, 'ramp');

  await drafts.discard(draft.id);
  assert.deepEqual(await drafts.read(), []);
});

test('only one open draft exists per area revision and markerAt validates segment hints', async () => {
  const { region, network, drafts } = await setup();
  const position = locate(network, rampMidpoint);
  assert.equal(position.kind, 'segment');
  await openDraft(drafts, region, position);

  const elsewhere = locate(network, upperLanding);
  await assert.rejects(() => drafts.open(region, elsewhere, 'ramp'), /Finish or discard/);

  assert.throws(() => markerAt(region, position, 'library-walk'), /does not match/);
  assert.throws(() => markerAt(region, { kind: 'segment', edgeId: 'missing', fraction: 0.4 }),
    /not on a local segment/);
});

test('draft edits survive storage and a corrupt store is reported, not silently reset', async () => {
  const { storage, region, network, drafts } = await setup();
  const position = positionOnRamp(region, network);
  const draft = await openDraft(drafts, region, position, undefined, { note: 'Old note' });
  await drafts.update(draft.id, { note: 'New note', windowMinutes: 60 });
  const stored: ReportDraft = (await new DraftStore(storage).read())[0]!;
  assert.equal(stored.note, 'New note');
  assert.equal(stored.windowMinutes, 60);

  await storage.setItem(draftStorageKey, '[{"broken":true}]');
  await assert.rejects(() => new DraftStore(storage).read(), /could not be read/);
});
