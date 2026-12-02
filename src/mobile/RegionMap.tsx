import { StyleSheet, View } from 'react-native';
import Svg, { Circle, Line, Text as MapText } from 'react-native-svg';
import type { Network, Point } from '../graph/network';
import type { Route } from '../journey/route';
import { pointFor, type Position } from '../locate/project';

const svgHeight = 205;

export function RegionMap({ network, route, position, blocked }: {
  network: Network;
  route?: Route;
  position?: Position;
  blocked: ReadonlySet<string>;
}) {
  const places = [...network.places.values()];
  const lowX = Math.min(...places.map(place => place.x)) - 12;
  const lowY = Math.min(...places.map(place => place.y)) - 12;
  const width = Math.max(...places.map(place => place.x)) + 18 - lowX;
  const height = Math.max(...places.map(place => place.y)) + 12 - lowY;
  const positionPoint = position && pointFor(network, position);

  return (
    <View style={styles.frame} accessible accessibilityLabel="Local street map. Route and position details are listed below.">
      <Svg width="100%" height={svgHeight} viewBox={[lowX, lowY, width, height].join(' ')} accessible={false}>
        {[...network.segments.values()].map(edge => {
          const from = network.places.get(edge.from);
          const to = network.places.get(edge.to);
          if (!from || !to) return null;
          const closed = edge.broken || blocked.has(edge.id);
          return <Line key={edge.id} x1={from.x} y1={from.y} x2={to.x} y2={to.y}
            stroke={closed ? '#a34731' : '#a1b4a5'} strokeWidth={closed ? 2 : 1.25}
            strokeDasharray={closed ? '3 2' : undefined} strokeLinecap="round" />;
        })}
        {route?.legs.map(({ arc, fromFraction, toFraction }, index) => {
          const from = network.places.get(arc.edge.from);
          const to = network.places.get(arc.edge.to);
          if (!from || !to) return null;
          const point = (fraction: number): Point => ({
            x: from.x + (to.x - from.x) * fraction, y: from.y + (to.y - from.y) * fraction,
          });
          const start = point(fromFraction);
          const end = point(toFraction);
          return <Line key={index} x1={start.x} y1={start.y} x2={end.x} y2={end.y}
            stroke="#09664f" strokeWidth={2.7} strokeLinecap="round" />;
        })}
        {places.map(place => (
          <Circle key={place.id} cx={place.x} cy={place.y}
            r={place.destination ? 2.7 : 1.5} fill={place.destination ? '#124d3d' : '#6a897a'} />
        ))}
        {places.filter(place => place.destination).map(place => (
          <MapText key={place.id} x={place.x} y={place.y - 4} fontSize={4.6} fontWeight="bold"
            fill="#152e27" textAnchor={place.x > lowX + width / 2 ? 'end' : 'start'}>{place.name}</MapText>
        ))}
        {positionPoint && <Circle cx={positionPoint.x} cy={positionPoint.y} r={3.5}
          fill="#1754a2" stroke="#fff" strokeWidth={1.2} />}
      </Svg>
    </View>
  );
}
const styles = StyleSheet.create({
  frame: { borderRadius: 14, borderWidth: 1, borderColor: '#c7d5c7', backgroundColor: '#edf2e8', overflow: 'hidden' },
});
