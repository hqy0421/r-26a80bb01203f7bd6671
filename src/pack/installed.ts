import { Network, type Place, type Segment } from '../graph/network';
import type { Region, RegionSource } from './catalog';

export interface DeviceStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

type StoredRegions = { schema: 1; regions: Region[] };

export const regionStorageKey = 'trailkind.regions.v1';

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function nonempty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function validateRegion(raw: unknown): Region {
  if (typeof raw !== 'object' || raw === null) throw new Error('Invalid region data.');
  const region = raw as Partial<Region>;
  if (!nonempty(region.id) || !nonempty(region.name) ||
      !finite(region.revision) || !Number.isSafeInteger(region.revision) || region.revision < 1 ||
      !Array.isArray(region.places) || !Array.isArray(region.segments)) {
    throw new Error('Invalid region header.');
  }

  const places = new Map<string, Place>();
  for (const place of region.places) {
    if (!place || !nonempty(place.id) || !nonempty(place.name) || places.has(place.id) ||
        !finite(place.x) || !finite(place.y) || typeof place.destination !== 'boolean') {
      throw new Error('Invalid or duplicate place.');
    }
    places.set(place.id, place);
  }
  if ([...places.values()].filter(place => place.destination).length < 2) {
    throw new Error('Region must contain two selectable places.');
  }

  const segments = new Map<string, Segment>();
  for (const edge of region.segments) {
    const from = edge && places.get(edge.from);
    const to = edge && places.get(edge.to);
    if (!edge || !nonempty(edge.id) || !nonempty(edge.name) || segments.has(edge.id) ||
        !from || !to || from.id === to.id || (from.x === to.x && from.y === to.y) ||
        !finite(edge.metres) || edge.metres <= 0 ||
        !finite(edge.slope) || Math.abs(edge.slope) > 100 ||
        !['both', 'forward', 'reverse'].includes(edge.direction) ||
        !['none', 'marked', 'signal'].includes(edge.crossing) ||
        !['paved', 'firm', 'loose'].includes(edge.surface) ||
        typeof edge.broken !== 'boolean' || !nonempty(edge.surveyedOn) ||
        !/^\d{4}-\d{2}-\d{2}$/.test(edge.surveyedOn) ||
        !Number.isFinite(Date.parse(edge.surveyedOn)) ||
        new Date(edge.surveyedOn).toISOString().slice(0, 10) !== edge.surveyedOn) {
      throw new Error('Invalid or duplicate segment.');
    }
    segments.set(edge.id, edge);
  }
  return { id: region.id, name: region.name, revision: region.revision,
    places: [...places.values()], segments: [...segments.values()] };
}

export function toNetwork(region: Region): Network {
  return new Network(region.places, region.segments);
}

export class InstalledRegions {
  constructor(private readonly device: DeviceStorage) {}

  async read(): Promise<Region[]> {
    const raw = await this.device.getItem(regionStorageKey);
    if (raw === null) return [];
    const stored = JSON.parse(raw) as Partial<StoredRegions> | null;
    if (stored?.schema !== 1 || !Array.isArray(stored.regions)) {
      throw new Error('Installed regions could not be read.');
    }
    const regions = stored.regions.map(validateRegion);
    if (new Set(regions.map(region => region.id)).size !== regions.length) {
      throw new Error('Installed regions contain duplicate identities.');
    }
    return regions;
  }

  async download(source: Pick<RegionSource, 'fetch'>, id: string): Promise<Region[]> {
    const region = validateRegion(await source.fetch(id));
    if (region.id !== id) throw new Error('Received a different region.');
    const previous = await this.read();
    const old = previous.find(candidate => candidate.id === id);
    if (old && old.revision > region.revision) throw new Error('A newer revision is already installed.');
    return this.save([...previous.filter(candidate => candidate.id !== id), region]);
  }

  async remove(id: string): Promise<Region[]> {
    return this.save((await this.read()).filter(region => region.id !== id));
  }

  private async save(regions: Region[]): Promise<Region[]> {
    const value: StoredRegions = { schema: 1, regions };
    await this.device.setItem(regionStorageKey, JSON.stringify(value));
    return regions;
  }
}
