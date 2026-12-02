import type { Network } from '../graph/network';
import type { Region } from '../pack/catalog';
import { forRegion, type Observation } from '../field/observations';
import { locate, type Fix, type Position } from '../locate/project';
import type { Profile } from '../rules/passability';
import { plan, type Route, type RouteResult } from './route';

export type Guidance = {
  regionId: string;
  revision: number;
  destination: string;
  position: Position;
  fix: Fix | null;
};

export function begin(route: Route): Guidance {
  return {
    regionId: route.regionId, revision: route.revision, destination: route.destination,
    position: route.origin, fix: null,
  };
}

export function relocate(network: Network, guidance: Guidance, fix: Fix): Guidance {
  return { ...guidance, fix, position: locate(network, fix) };
}

export function preview(region: Region, network: Network, origin: string, destination: string,
                        profile: Profile, records: readonly Observation[], at: number): RouteResult {
  return plan(network, {
    regionId: region.id, revision: region.revision, origin: { kind: 'place', placeId: origin },
    destination, profile, observations: forRegion(records, region), at,
  });
}

export function resume(region: Region, network: Network, guidance: Guidance,
                       profile: Profile, records: readonly Observation[], at: number): RouteResult {
  if (guidance.regionId !== region.id || guidance.revision !== region.revision) {
    return { kind: 'unavailable', cause: 'location', blocked: [] };
  }
  return plan(network, {
    regionId: region.id, revision: region.revision, origin: guidance.position,
    destination: guidance.destination, profile, observations: forRegion(records, region), at,
  });
}
