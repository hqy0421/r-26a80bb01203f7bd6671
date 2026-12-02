import type { Region } from '../pack/catalog';
import type { DeviceStorage } from '../pack/installed';
import type { Position } from '../locate/project';

export type DraftMarker = {
  edgeId: string;
  fraction: number;
};

export type ReportDraft = {
  id: string;
  regionId: string;
  revision: number;
  anchor: Position;
  marker: DraftMarker;
  note: string;
  windowMinutes: number;
};

export type DraftInput = Partial<Pick<ReportDraft, 'note' | 'windowMinutes'>>;
export type DraftPatch = Partial<Pick<ReportDraft, 'note' | 'windowMinutes'>>;

const minute = 60_000;

/** The record points at the seen segment; its window opens when the report is saved. */
export function toObservationInput(draft: ReportDraft, now: number): {
  edgeId: string;
  note: string;
  startsAt: number;
  endsAt: number;
} {
  return {
    edgeId: draft.marker.edgeId,
    note: draft.note,
    startsAt: now,
    endsAt: now + draft.windowMinutes * minute,
  };
}

export const draftStorageKey = 'trailkind.drafts.v1';
const maxWindowMinutes = 24 * 60;

function finiteInUnitInterval(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
}

function isConfirmedPosition(value: unknown): value is Exclude<Position, { kind: 'lost' }> {
  if (typeof value !== 'object' || value === null) return false;
  const position = value as Position;
  if (position.kind === 'place') {
    return typeof position.placeId === 'string' && position.placeId.length > 0;
  }
  if (position.kind === 'segment') {
    return typeof position.edgeId === 'string' && position.edgeId.length > 0 &&
      finiteInUnitInterval(position.fraction);
  }
  return false;
}

function validDraft(raw: unknown): raw is ReportDraft {
  if (typeof raw !== 'object' || raw === null) return false;
  const draft = raw as Partial<ReportDraft>;
  return typeof draft.id === 'string' && draft.id.length > 0 &&
    typeof draft.regionId === 'string' && draft.regionId.length > 0 &&
    typeof draft.revision === 'number' && Number.isSafeInteger(draft.revision) && draft.revision > 0 &&
    isConfirmedPosition(draft.anchor) &&
    typeof draft.marker === 'object' && draft.marker !== null &&
    typeof draft.marker.edgeId === 'string' && draft.marker.edgeId.length > 0 &&
    finiteInUnitInterval(draft.marker.fraction) &&
    typeof draft.note === 'string' &&
    typeof draft.windowMinutes === 'number' &&
    Number.isSafeInteger(draft.windowMinutes) &&
    draft.windowMinutes > 0 && draft.windowMinutes <= maxWindowMinutes;
}

function normaliseWindow(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 30;
  return Math.min(maxWindowMinutes, Math.max(1, Math.round(value)));
}

/**
 * Resolve a confirmed position into a segment marker. A lost fix can never be a
 * marker. At a junction the segment has to be supplied explicitly, because a
 * place alone does not identify one segment.
 */
export function markerAt(region: Region, position: Position, edgeHint?: string): DraftMarker {
  if (position.kind === 'lost') {
    throw new Error('An unconfirmed location cannot be used as a report marker.');
  }
  if (position.kind === 'segment') {
    if (edgeHint !== undefined && edgeHint !== position.edgeId) {
      throw new Error('The chosen segment does not match the confirmed position.');
    }
    if (!region.segments.some(edge => edge.id === position.edgeId)) {
      throw new Error('The confirmed position is not on a local segment.');
    }
    return { edgeId: position.edgeId, fraction: position.fraction };
  }

  if (!edgeHint) {
    throw new Error('Choose the segment where you found the obstacle.');
  }
  const edge = region.segments.find(candidate => candidate.id === edgeHint);
  if (!edge) throw new Error('Choose a local segment for the report.');
  const fraction = edge.from === position.placeId ? 0 :
    edge.to === position.placeId ? 1 : null;
  if (fraction === null) {
    throw new Error('The chosen segment does not meet the confirmed position.');
  }
  return { edgeId: edge.id, fraction };
}

export class DraftStore {
  constructor(private readonly device: DeviceStorage) {}

  async read(): Promise<ReportDraft[]> {
    const raw = await this.device.getItem(draftStorageKey);
    if (raw === null) return [];
    const entries: unknown = JSON.parse(raw);
    if (!Array.isArray(entries) || !entries.every(validDraft) ||
        new Set(entries.map(draft => draft.id)).size !== entries.length) {
      throw new Error('Field report drafts could not be read.');
    }
    return entries;
  }

  /** Snapshot the seen position. Later relocation can never reach this draft. */
  async open(region: Region, position: Position, edgeHint?: string, input: DraftInput = {}): Promise<ReportDraft[]> {
    const marker = markerAt(region, position, edgeHint);
    const drafts = await this.read();
    if (drafts.some(draft => draft.regionId === region.id && draft.revision === region.revision)) {
      throw new Error('Finish or discard the open field report before starting another.');
    }
    const id = this.nextId(drafts, region, marker);
    const draft: ReportDraft = {
      id,
      regionId: region.id,
      revision: region.revision,
      anchor: position,
      marker,
      note: input.note ?? '',
      windowMinutes: normaliseWindow(input.windowMinutes),
    };
    if (!validDraft(draft)) throw new Error('The field report could not be started.');
    return this.persist([...drafts, draft]);
  }

  async update(id: string, patch: DraftPatch): Promise<ReportDraft[]> {
    const drafts = await this.read();
    const next = drafts.map(draft => {
      if (draft.id !== id) return draft;
      const updated: ReportDraft = { ...draft };
      if (typeof patch.note === 'string') updated.note = patch.note;
      if (patch.windowMinutes !== undefined) updated.windowMinutes = normaliseWindow(patch.windowMinutes);
      return updated;
    });
    if (!next.some(draft => draft.id === id)) {
      throw new Error('The field report is no longer available.');
    }
    return this.persist(next);
  }

  /** Explicit marker change. The original anchor is preserved; a lost fix is rejected. */
  async reanchor(region: Region, id: string, position: Position, edgeHint?: string): Promise<ReportDraft[]> {
    const drafts = await this.read();
    if (!drafts.some(draft => draft.id === id)) {
      throw new Error('The field report is no longer available.');
    }
    const marker = markerAt(region, position, edgeHint);
    return this.persist(drafts.map(draft => draft.id === id ? { ...draft, marker } : draft));
  }

  async discard(id: string): Promise<ReportDraft[]> {
    return this.persist((await this.read()).filter(draft => draft.id !== id));
  }

  private nextId(drafts: readonly ReportDraft[], region: Region, marker: DraftMarker): string {
    const base = ['draft', region.id, region.revision, marker.edgeId, marker.fraction].join('/');
    let serial = 1;
    while (drafts.some(draft => draft.id === base + '/' + serial)) serial++;
    return base + '/' + serial;
  }

  private async persist(drafts: ReportDraft[]): Promise<ReportDraft[]> {
    await this.device.setItem(draftStorageKey, JSON.stringify(drafts));
    return drafts;
  }
}
