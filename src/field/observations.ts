import type { Region } from '../pack/catalog';
import type { DeviceStorage } from '../pack/installed';

export type Observation = {
  id: string;
  regionId: string;
  revision: number;
  edgeId: string;
  note: string;
  startsAt: number;
  endsAt: number;
};
export type NewObservation = Pick<Observation, 'edgeId' | 'note' | 'startsAt' | 'endsAt'>;
export const observationStorageKey = 'trailkind.observations.v1';

function validTime(time: unknown): time is number {
  return typeof time === 'number' && Number.isSafeInteger(time) &&
    Math.abs(time) <= 8_640_000_000_000_000;
}

function valid(record: unknown): record is Observation {
  if (typeof record !== 'object' || record === null) return false;
  const row = record as Partial<Observation>;
  return typeof row.id === 'string' && row.id.length > 0 &&
    typeof row.regionId === 'string' && row.regionId.length > 0 &&
    typeof row.revision === 'number' && Number.isSafeInteger(row.revision) && row.revision > 0 &&
    typeof row.edgeId === 'string' && row.edgeId.length > 0 &&
    typeof row.note === 'string' && row.note.trim().length > 0 &&
    validTime(row.startsAt) && validTime(row.endsAt) && row.endsAt > row.startsAt;
}

export function forRegion(records: readonly Observation[], region: Region): Observation[] {
  const edges = new Set(region.segments.map(edge => edge.id));
  return records.filter(row =>
    row.regionId === region.id && row.revision === region.revision && edges.has(row.edgeId));
}

export class FieldLog {
  constructor(private readonly device: DeviceStorage) {}

  async read(): Promise<Observation[]> {
    const raw = await this.device.getItem(observationStorageKey);
    if (raw === null) return [];
    const entries: unknown = JSON.parse(raw);
    if (!Array.isArray(entries) || !entries.every(valid) ||
        new Set(entries.map(row => row.id)).size !== entries.length) {
      throw new Error('Field observations could not be read.');
    }
    return entries;
  }

  async add(region: Region, input: NewObservation): Promise<Observation[]> {
    const records = await this.read();
    const base = [region.id, region.revision, input.edgeId, input.startsAt].join('/');
    let serial = 1;
    while (records.some(row => row.id === base + '/' + serial)) serial++;
    const record = { ...input, note: input.note.trim(), id: base + '/' + serial,
      regionId: region.id, revision: region.revision };
    if (!valid(record) || !region.segments.some(edge => edge.id === input.edgeId)) {
      throw new Error('Enter a reason and a valid observation window for a local segment.');
    }
    return this.persist([...records, record]);
  }

  async withdraw(id: string): Promise<Observation[]> {
    return this.persist((await this.read()).filter(row => row.id !== id));
  }

  private async persist(records: Observation[]): Promise<Observation[]> {
    await this.device.setItem(observationStorageKey, JSON.stringify(records));
    return records;
  }
}
