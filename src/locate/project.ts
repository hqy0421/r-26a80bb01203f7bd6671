import type { Network, Point } from '../graph/network';

export type Fix = Point & { accuracy: number };
export type Position =
  | { kind: 'place'; placeId: string }
  | { kind: 'segment'; edgeId: string; fraction: number }
  | { kind: 'lost'; nearestMetres: number | null };

const junctionRadius = 3;
const maxSnapDistance = 14;

export function locate(network: Network, fix: Fix): Position {
  if (![fix.x, fix.y, fix.accuracy].every(Number.isFinite) ||
      fix.accuracy < 0 || fix.accuracy > maxSnapDistance) {
    return { kind: 'lost', nearestMetres: null };
  }

  let placeId: string | undefined;
  let junctionDistance = Infinity;
  for (const place of network.places.values()) {
    const distance = Math.hypot(fix.x - place.x, fix.y - place.y);
    if (distance < junctionDistance || (distance === junctionDistance && place.id < (placeId ?? ''))) {
      placeId = place.id;
      junctionDistance = distance;
    }
  }
  if (placeId && junctionDistance <= junctionRadius) return { kind: 'place', placeId };

  let nearest = Infinity;
  let best: Position | undefined;
  for (const edge of network.segments.values()) {
    const from = network.places.get(edge.from);
    const to = network.places.get(edge.to);
    if (!from || !to) continue;
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const lengthSquared = dx * dx + dy * dy;
    if (lengthSquared === 0) continue;
    const projection = ((fix.x - from.x) * dx + (fix.y - from.y) * dy) / lengthSquared;
    const fraction = Math.max(0, Math.min(1, projection));
    const gap = Math.hypot(fix.x - from.x - fraction * dx, fix.y - from.y - fraction * dy);
    if (gap < nearest || (gap === nearest && best?.kind === 'segment' && edge.id < best.edgeId)) {
      nearest = gap;
      best = fraction === 0 ? { kind: 'place', placeId: from.id } :
        fraction === 1 ? { kind: 'place', placeId: to.id } : { kind: 'segment', edgeId: edge.id, fraction };
    }
  }

  return best && nearest <= Math.max(junctionRadius, fix.accuracy) ? best :
    { kind: 'lost', nearestMetres: Number.isFinite(nearest) ? nearest : null };
}

export function pointFor(network: Network, position: Position): Point | undefined {
  if (position.kind === 'lost') return;
  if (position.kind === 'place') return network.places.get(position.placeId);

  const edge = network.segments.get(position.edgeId);
  const from = edge && network.places.get(edge.from);
  const to = edge && network.places.get(edge.to);
  if (from && to) {
    return { x: from.x + (to.x - from.x) * position.fraction, y: from.y + (to.y - from.y) * position.fraction };
  }
}
