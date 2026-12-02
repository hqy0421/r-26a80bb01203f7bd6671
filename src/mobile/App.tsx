import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Pressable, SafeAreaView, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { RegionSource, type Region } from '../pack/catalog';
import { InstalledRegions, toNetwork } from '../pack/installed';
import { FieldLog, forRegion, type Observation } from '../field/observations';
import { DraftStore, toObservationInput, type ReportDraft } from '../field/drafts';
import { active, profiles } from '../rules/passability';
import { begin, preview, relocate, resume, type Guidance } from '../journey/session';
import type { RouteResult } from '../journey/route';
import { RegionMap } from './RegionMap';

const source = new RegionSource();
const installed = new InstalledRegions(AsyncStorage);
const field = new FieldLog(AsyncStorage);
const draftStore = new DraftStore(AsyncStorage);
const minute = 60_000;
const demoStart = Date.UTC(2025, 5, 16, 10);

function Action({ label, onPress, selected, disabled, primary }: {
  label: string;
  onPress: () => void;
  selected?: boolean;
  disabled?: boolean;
  primary?: boolean;
}) {
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ selected, disabled }}
      onPress={onPress} disabled={disabled}
      style={({ pressed }) => [styles.action, (selected || primary) && styles.chosen,
        disabled && styles.disabled, pressed && styles.pressed]}>
      <Text style={[styles.actionText, (selected || primary) && styles.chosenText]}>{label}</Text>
    </Pressable>
  );
}

function Card({ title, children }: { title: string; children: ReactNode }) {
  return <View style={styles.card}><Text accessibilityRole="header" style={styles.heading}>{title}</Text>{children}</View>;
}

function RouteDetails({ result, region }: { result: RouteResult; region: Region }) {
  if (result.kind === 'unavailable') {
    const message = {
      location: 'Position unavailable. Use a usable location sample to resume.',
      'blocked-position': 'Stopped at the current segment. No allowed way off this segment is confirmed.',
      disconnected: 'No route meets the selected conditions.',
    }[result.cause];
    return <View style={styles.stack}>
      <Text accessibilityLiveRegion="polite" style={styles.warning}>{message}</Text>
      {result.blocked.map(({ arc, reasons }) => (
        <Text key={arc.edge.id + '/' + arc.direction} style={styles.body}>
          {arc.edge.name} toward {region.places.find(place => place.id === arc.to)?.name ?? arc.to}
          {' · '}{reasons.map(reason => reason.message).join(' ')}
        </Text>
      ))}
    </View>;
  }
  return <View style={styles.stack}>
    <Text accessibilityLiveRegion="polite" style={styles.summary}>
      {result.legs.length ? Math.round(result.metres) + ' m remaining' : 'At the destination'}
    </Text>
    {result.legs.map(({ arc, metres, fromFraction }, i) => (
      <View key={arc.edge.id + '/' + i} style={styles.leg}>
        <Text style={styles.label}>{arc.edge.name} · {Math.round(metres)} m</Text>
        <Text style={styles.body}>
          {fromFraction > 0 && fromFraction < 1 ? 'From current position toward ' : 'Toward '}
          {region.places.find(place => place.id === arc.to)?.name ?? arc.to}
          {' · grade '}{arc.slope}% · {arc.edge.surface}
        </Text>
        <Text style={styles.muted}>
          {arc.edge.crossing === 'none' ? 'Path' : arc.edge.crossing === 'signal' ? 'Signal crossing' : 'Marked crossing'}
          {' · survey '}{arc.edge.surveyedOn}
        </Text>
      </View>
    ))}
  </View>;
}

export default function App() {
  const [regions, setRegions] = useState<Region[]>([]);
  const [records, setRecords] = useState<Observation[]>([]);
  const [regionId, setRegionId] = useState('');
  const [offline, setOffline] = useState(false);
  const [busy, setBusy] = useState(true);
  const [storageReady, setStorageReady] = useState(false);
  const [notice, setNotice] = useState('');
  const [origin, setOrigin] = useState('');
  const [destination, setDestination] = useState('');
  const [profileId, setProfileId] = useState(profiles[0]!.id);
  const [guidance, setGuidance] = useState<Guidance | null>(null);
  const [at, setAt] = useState(demoStart);
  const [drafts, setDrafts] = useState<ReportDraft[]>([]);
  const [draftNote, setDraftNote] = useState('');
  const [draftWindow, setDraftWindow] = useState(30);
  const writeInProgress = useRef(false);
  const trackedDraftId = useRef<string | undefined>(undefined);

  const region = regions.find(item => item.id === regionId);
  const network = region && toNetwork(region);
  const profile = profiles.find(item => item.id === profileId) ?? profiles[0]!;
  const destinations = region?.places.filter(place => place.destination) ?? [];
  const observations = region ? forRegion(records, region) : [];
  const draft = drafts.find(item => region && item.regionId === region.id && item.revision === region.revision);

  useEffect(() => {
    if (draft?.id !== trackedDraftId.current) {
      trackedDraftId.current = draft?.id;
      setDraftNote(draft?.note ?? '');
      setDraftWindow(draft?.windowMinutes ?? 30);
    }
  }, [draft?.id, draft?.note, draft?.windowMinutes]);
  const activeIds = new Set(observations.filter(row => active(row, at)).map(row => row.edgeId));
  const result = region && network ? (
    guidance ? resume(region, network, guidance, profile, records, at) :
      origin && destination ? preview(region, network, origin, destination, profile, records, at) : undefined
  ) : undefined;

  function selectRegion(next?: Region) {
    const places = next?.places.filter(place => place.destination) ?? [];
    setRegionId(next?.id ?? '');
    setOrigin(places[0]?.id ?? '');
    setDestination(places[1]?.id ?? '');
    setGuidance(null);
  }

  useEffect(() => {
    let live = true;
    Promise.all([installed.read(), field.read(), draftStore.read()]).then(([storedRegions, storedRecords, storedDrafts]) => {
      if (!live) return;
      setRegions(storedRegions);
      setRecords(storedRecords);
      setDrafts(storedDrafts);
      selectRegion(storedRegions[0]);
      setStorageReady(true);
    }).catch(error => {
      if (live) setNotice(String(error.message ?? error));
    }).finally(() => {
      if (live) setBusy(false);
    });
    return () => { live = false; };
  }, []);

  async function write(operation: () => Promise<void>) {
    if (writeInProgress.current || !storageReady) return;
    writeInProgress.current = true;
    setBusy(true);
    setNotice('');
    try {
      await operation();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Device storage is unavailable.');
    } finally {
      setBusy(false);
      writeInProgress.current = false;
    }
  }

  function download(id: string) {
    if (offline) return;
    void write(async () => {
      const next = await installed.download(source, id);
      setRegions(next);
      if (!regionId) selectRegion(next.find(item => item.id === id));
      setNotice('Region saved to this device.');
    });
  }

  function remove(id: string) {
    if (guidance?.regionId === id) return;
    void write(async () => {
      const next = await installed.remove(id);
      setRegions(next);
      if (id === regionId) selectRegion(next[0]);
      setNotice('Region removed from this device.');
    });
  }

  function openReport(edgeHint?: string) {
    if (!region || draft) return;
    const position = guidance?.position;
    if (!position || position.kind === 'lost') {
      setNotice('Confirm your location before reporting an obstacle.');
      return;
    }
    void write(async () => {
      setDrafts(await draftStore.open(region, position, edgeHint));
      setNotice('Field report started at the seen location.');
    });
  }

  function openManualReport(edgeId: string) {
    if (!region || draft) return;
    const position = guidance?.position;
    if (position && position.kind !== 'lost') {
      openReport(edgeId);
      return;
    }
    // No active walk: the chosen segment midpoint is the seen position.
    void write(async () => {
      setDrafts(await draftStore.open(region, { kind: 'segment', edgeId, fraction: 0.5 }));
      setNotice('Field report started on the selected segment.');
    });
  }

  function changeMarker(edgeId: string) {
    if (!region || !draft) return;
    const position = guidance?.position;
    if (!position || position.kind === 'lost') {
      setNotice('An unconfirmed location cannot be used as a report marker. The marker was not changed.');
      return;
    }
    void write(async () => {
      setDrafts(await draftStore.reanchor(region, draft.id, position, edgeId));
      setNotice('Report marker moved to the confirmed segment.');
    });
  }

  function editNote(text: string) {
    setDraftNote(text);
  }

  function editWindow(windowMinutes: number) {
    setDraftWindow(windowMinutes);
  }

  async function flushDraftEdits(): Promise<ReportDraft | undefined> {
    if (!draft) return undefined;
    if (draft.note !== draftNote || draft.windowMinutes !== draftWindow) {
      const next = await draftStore.update(draft.id, { note: draftNote, windowMinutes: draftWindow });
      setDrafts(next);
      return next.find(item => item.id === draft.id);
    }
    return draft;
  }

  function saveReport() {
    if (!region || !draft) return;
    if (!draftNote.trim()) {
      setNotice('Enter a closure reason before saving the report.');
      return;
    }
    void write(async () => {
      const current = await flushDraftEdits();
      if (!current) return;
      // The draft id makes a retry after a failed write idempotent: one record only.
      const next = await field.add(region, toObservationInput(current, at), current.id);
      setRecords(next);
      setDrafts(await draftStore.discard(current.id));
      setNotice('Closure saved on this device.');
    });
  }

  function discardReport() {
    if (!draft) return;
    void write(async () => {
      await flushDraftEdits();
      setDrafts(await draftStore.discard(draft.id));
      setNotice('Field report discarded.');
    });
  }

  function withdraw(id: string) {
    void write(async () => {
      setRecords(await field.withdraw(id));
      setNotice('Closure withdrawn.');
    });
  }

  const position = guidance?.position;
  const positionName = position?.kind === 'place' ? network?.places.get(position.placeId)?.name :
    position?.kind === 'segment' ? network?.segments.get(position.edgeId)?.name +
      ' · ' + Math.round(position.fraction * 100) + '% from mapped start' : 'Unconfirmed location';

  function positionLabel(target: ReportDraft['anchor']): string {
    if (target.kind === 'place') return network?.places.get(target.placeId)?.name ?? target.placeId;
    if (target.kind === 'segment') {
      return (network?.segments.get(target.edgeId)?.name ?? target.edgeId) +
        ' · ' + Math.round(target.fraction * 100) + '% from mapped start';
    }
    return 'Unconfirmed location';
  }

  function markerLabel(target: ReportDraft['marker']): string {
    return (network?.segments.get(target.edgeId)?.name ?? target.edgeId) +
      ' · ' + Math.round(target.fraction * 100) + '% from mapped start';
  }

  const markerMoved = draft !== undefined && (
    draft.anchor.kind !== 'segment' ||
    draft.anchor.edgeId !== draft.marker.edgeId ||
    draft.anchor.fraction !== draft.marker.fraction
  );

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
        <View style={styles.header}>
          <Text accessibilityRole="header" style={styles.brand}>TrailKind</Text>
          <Text style={styles.subtitle}>Offline accessible walks</Text>
          <Text style={styles.headerStatus}>{offline ? 'Offline mode' : 'Sample catalogue available'}</Text>
        </View>
        <View style={styles.content}>
          <Card title="Offline areas">
            <Text style={styles.body}>The sample catalogue uses synthetic maps. Saved areas and closures stay on this device.</Text>
            <Action label={offline ? 'Reconnect catalogue' : 'Work offline'} selected={offline} onPress={() => setOffline(!offline)} />
            {source.list().map(entry => {
              const local = regions.find(item => item.id === entry.id);
              return <View style={styles.region} key={entry.id}>
                <View style={styles.stack}>
                  <Text style={styles.label}>{entry.name}</Text>
                  <Text style={styles.muted}>{local ? 'Saved · revision ' + local.revision : 'Not downloaded'}</Text>
                </View>
                <View style={styles.row}>
                  {local ? <>
                    <Action label={regionId === local.id ? 'Area selected' : 'Open area'}
                      selected={regionId === local.id} disabled={busy || guidance !== null}
                      onPress={() => selectRegion(local)} />
                    <Action label="Remove area" disabled={busy || guidance?.regionId === local.id}
                      onPress={() => remove(local.id)} />
                    {entry.revision > local.revision && <Action label="Update area" disabled={offline || busy || guidance !== null}
                      onPress={() => download(entry.id)} />}
                  </> : <Action label="Download area" primary disabled={offline || busy || !storageReady}
                    onPress={() => download(entry.id)} />}
                </View>
              </View>;
            })}
          </Card>
          {(busy || notice) && <Text accessibilityLiveRegion="polite" style={styles.body}>
            {busy ? 'Reading or saving device data…' : notice}
          </Text>}
          {region && network && <>
            <Card title={region.name + ' map'}>
              <RegionMap network={network} route={result?.kind === 'route' ? result : undefined}
                position={position} blocked={activeIds} />
              <View style={styles.row}>
                <Text style={styles.muted}>Green route · blue location · dashed closure</Text>
                <Text style={styles.muted}>{new Date(at).toISOString().slice(11, 16)} UTC sample time</Text>
              </View>
              <Action label="Advance sample clock by 15 minutes" disabled={busy} onPress={() => setAt(at + 15 * minute)} />
            </Card>
            <Card title={guidance ? 'Active walk' : 'Plan a walk'}>
              {guidance ? <View style={styles.stack}>
                <Text style={styles.label}>{'To ' + (network.places.get(guidance.destination)?.name ?? guidance.destination)}</Text>
                <Text accessibilityLiveRegion="polite" style={styles.body}>{positionName}</Text>
              </View> : <>
                <Text style={styles.label}>From</Text>
                <View style={styles.row}>{destinations.map(place =>
                  <Action key={place.id} label={place.name} selected={origin === place.id} disabled={busy}
                    onPress={() => setOrigin(place.id)} />)}</View>
                <Text style={styles.label}>To</Text>
                <View style={styles.row}>{destinations.map(place =>
                  <Action key={place.id} label={place.name} selected={destination === place.id} disabled={busy}
                    onPress={() => setDestination(place.id)} />)}</View>
              </>}
              <Text style={styles.label}>Access profile</Text>
              <View style={styles.row}>{profiles.map(item =>
                <Action key={item.id} label={item.label} selected={item.id === profileId} disabled={busy}
                  onPress={() => setProfileId(item.id)} />)}</View>
              {result && <RouteDetails result={result} region={region} />}
              {guidance ? <Action label="End walk" disabled={busy} onPress={() => setGuidance(null)} /> :
                result?.kind === 'route' && result.legs.length > 0 &&
                <Action label="Start walk" primary disabled={busy} onPress={() => setGuidance(begin(result))} />}
            </Card>
            {guidance && <Card title="Location samples">
              <Text style={styles.body}>Select a junction or a measured point on a segment. Routing starts from the projected position.</Text>
              <Action label="Report obstacle at current location" primary
                disabled={busy || !!draft || position?.kind !== 'segment'}
                onPress={() => openReport()} />
              <View style={styles.row}>{region.places.map(place =>
                <Action key={place.id} label={place.name} disabled={busy}
                  onPress={() => setGuidance(relocate(network, guidance, { x: place.x, y: place.y, accuracy: 3 }))} />)}</View>
              <View style={styles.row}>
                {region.segments.map(edge => {
                  const a = network.places.get(edge.from);
                  const b = network.places.get(edge.to);
                  if (!a || !b) return null;
                  return <Action key={edge.id} label={'Midpoint · ' + edge.name} disabled={busy}
                    onPress={() => setGuidance(relocate(network, guidance,
                      { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, accuracy: 3 }))} />;
                })}
                <Action label="Location unavailable" disabled={busy}
                  onPress={() => setGuidance(relocate(network, guidance, { x: 0, y: 0, accuracy: 90 }))} />
              </View>
            </Card>}
            <Card title="Field closures">
              <Text style={styles.body}>
                Starting a report pins it to the location where you saw the obstacle. Later location samples and route changes never move it.
              </Text>
              {!draft && <>
                {guidance ? <View style={styles.stack}>
                  <Text style={styles.muted}>Current position · {positionName}</Text>
                  <Action label="Report obstacle here" primary disabled={busy || position?.kind !== 'segment'}
                    onPress={() => openReport()} />
                  {position?.kind === 'lost' &&
                    <Text style={styles.warning}>Confirm your location before reporting an obstacle.</Text>}
                  {position?.kind === 'place' &&
                    <Text style={styles.muted}>At a junction, pick the segment where the obstacle starts:</Text>}
                  {position?.kind === 'segment' &&
                    <Text style={styles.muted}>Or pick a different segment if the obstacle starts there:</Text>}
                  <View style={styles.row}>{region.segments.map(edge =>
                    <Action key={edge.id} label={edge.name} disabled={busy || position?.kind === 'lost'}
                      onPress={() => openReport(edge.id)} />)}</View>
                </View> : <View style={styles.stack}>
                  <Text style={styles.muted}>No active walk. Choose the segment where you found the obstacle:</Text>
                  <View style={styles.row}>{region.segments.map(edge =>
                    <Action key={edge.id} label={edge.name} disabled={busy}
                      onPress={() => openManualReport(edge.id)} />)}</View>
                </View>}
              </>}
              {draft && <View style={styles.stack}>
                <Text style={styles.label}>Draft field report</Text>
                <Text style={styles.muted}>Seen at (fixed) · {positionLabel(draft.anchor)}</Text>
                <Text style={styles.muted}>Record points to · {markerLabel(draft.marker)}</Text>
                {markerMoved && <Text style={styles.muted}>The marker was moved explicitly; the original seen location stays on record.</Text>}
                <Text style={styles.muted}>To change the marker, pick a confirmed segment. An unconfirmed location is refused.</Text>
                <View style={styles.row}>{region.segments.map(edge =>
                  <Action key={edge.id} label={edge.name} selected={draft.marker.edgeId === edge.id} disabled={busy}
                    onPress={() => changeMarker(edge.id)} />)}</View>
                {position?.kind === 'lost' &&
                  <Text style={styles.warning}>Location unconfirmed: marker changes are blocked until a valid fix arrives.</Text>}
                <TextInput accessibilityLabel="Closure reason" placeholder="Closure reason" placeholderTextColor="#596b62"
                  style={styles.input} value={draftNote} editable={!busy} maxLength={160}
                  onChangeText={editNote} />
                <View style={styles.row}>{[15, 30, 60].map(duration =>
                  <Action key={duration} label={duration + ' min'} selected={draftWindow === duration} disabled={busy}
                    onPress={() => editWindow(duration)} />)}</View>
                <View style={styles.row}>
                  <Action label="Save closure" primary disabled={busy || !draftNote.trim()} onPress={saveReport} />
                  <Action label="Discard report" disabled={busy} onPress={discardReport} />
                </View>
              </View>}
              {observations.map(row => (
                <View key={row.id} style={styles.leg}>
                  <Text style={styles.label}>{network.segments.get(row.edgeId)?.name ?? row.edgeId} · {row.note}</Text>
                  <Text style={styles.muted}>
                    {active(row, at) ? 'Active' : at < row.startsAt ? 'Scheduled' : 'Expired'} · through{' '}
                    {new Date(row.endsAt).toISOString().slice(11, 16)} UTC
                  </Text>
                  <Action label="Withdraw closure" disabled={busy} onPress={() => withdraw(row.id)} />
                </View>
              ))}
            </Card>
          </>}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#f4f6ef' },
  page: { width: '100%', maxWidth: 660, alignSelf: 'center', paddingBottom: 36 },
  header: { backgroundColor: '#154838', padding: 24, paddingTop: 34, gap: 5 },
  brand: { fontSize: 34, fontWeight: '800', letterSpacing: -1, color: '#f5f9ea' },
  subtitle: { color: '#e2edde', fontSize: 16 },
  headerStatus: { marginTop: 10, fontSize: 14, fontWeight: '700', color: '#e0f2ae' },
  content: { padding: 14, gap: 12 },
  card: { backgroundColor: '#fff', borderColor: '#dbe4d9', borderWidth: 1,
    borderRadius: 16, padding: 15, gap: 10 },
  heading: { color: '#163b2e', fontWeight: '800', fontSize: 20 },
  body: { fontSize: 15, lineHeight: 21, color: '#253c32' },
  label: { fontSize: 15, fontWeight: '700', color: '#172e25' },
  muted: { color: '#456054', fontSize: 13, lineHeight: 18 },
  region: { borderTopWidth: 1, borderColor: '#dbe4d9', paddingTop: 10, gap: 7 },
  stack: { gap: 5 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
  action: { minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start',
    borderRadius: 10, backgroundColor: '#eaf0e5', borderColor: '#d7e3d4',
    borderWidth: 1, paddingHorizontal: 12, paddingVertical: 7 },
  chosen: { borderColor: '#1b5d47', backgroundColor: '#1b5d47' },
  actionText: { fontSize: 14, fontWeight: '600', color: '#193d30' },
  chosenText: { color: '#fff' },
  disabled: { opacity: 0.48 },
  pressed: { opacity: 0.75 },
  summary: { fontSize: 17, fontWeight: '800', color: '#165440' },
  warning: { fontSize: 15, lineHeight: 21, fontWeight: '700', color: '#863a29' },
  leg: { borderTopWidth: 1, borderColor: '#dbe4d9', paddingVertical: 8, gap: 3 },
  input: { padding: 10, borderColor: '#aebfb3', borderWidth: 1, borderRadius: 10,
    color: '#253c32', minHeight: 44, fontSize: 15 },
});
