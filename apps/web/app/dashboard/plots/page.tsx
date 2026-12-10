'use client';

import { Show, useApi } from '../ui';

interface MapPlot {
  id: string;
  crop: string;
  status: string;
  areaHa: string | null;
  geometry:
    | { type: 'Point'; coordinates: [number, number] }
    | { type: 'Polygon'; coordinates: [number, number][][] };
}

const WIDTH = 800;
const HEIGHT = 560;
const COLOURS: Record<string, string> = { ok: '#1b7a3a', flagged: '#b06d00', rejected: '#b3261e' };

/**
 * The cooperative's plots, drawn from their own coordinates. There's no background map, so no
 * plot locations are sent to a map tile service.
 */
function PlotMap({ plots }: { plots: MapPlot[] }) {
  const positions = plots.flatMap((plot) =>
    plot.geometry.type === 'Point'
      ? [plot.geometry.coordinates]
      : (plot.geometry.coordinates[0] ?? []),
  );
  if (positions.length === 0) return <p>No plots mapped yet.</p>;
  const lons = positions.map(([lon]) => lon);
  const lats = positions.map(([, lat]) => lat);
  const [minLon, maxLon, minLat, maxLat] = [
    Math.min(...lons),
    Math.max(...lons),
    Math.min(...lats),
    Math.max(...lats),
  ];
  // Longitude degrees are shorter away from the equator. Kenya is near it, but scale anyway.
  const squash = Math.cos((((minLat + maxLat) / 2) * Math.PI) / 180);
  const span = Math.max((maxLon - minLon) * squash, maxLat - minLat, 1e-5);
  const scale = (Math.min(WIDTH, HEIGHT) - 40) / span;
  const x = (lon: number) => 20 + (lon - minLon) * squash * scale;
  const y = (lat: number) => HEIGHT - 20 - (lat - minLat) * scale;
  return (
    <svg
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      className="plot-map"
      role="img"
      aria-label={`Map of ${plots.length} plots`}
    >
      {plots.map((plot) => {
        const colour = COLOURS[plot.status] ?? '#555';
        const title = `${plot.crop}, ${plot.status}${plot.areaHa ? `, ${Number(plot.areaHa).toFixed(2)} ha` : ', point'}`;
        return plot.geometry.type === 'Point' ? (
          <circle
            key={plot.id}
            cx={x(plot.geometry.coordinates[0])}
            cy={y(plot.geometry.coordinates[1])}
            r={4}
            fill={colour}
          >
            <title>{title}</title>
          </circle>
        ) : (
          <polygon
            key={plot.id}
            points={(plot.geometry.coordinates[0] ?? [])
              .map(([lon, lat]) => `${x(lon)},${y(lat)}`)
              .join(' ')}
            fill={colour}
            fillOpacity={0.35}
            stroke={colour}
          >
            <title>{title}</title>
          </polygon>
        );
      })}
    </svg>
  );
}

export default function Plots() {
  const { result } = useApi<{ items: MapPlot[] }>('plots/map');
  return (
    <>
      <h1>Plots map</h1>
      <p>Green: no problems. Orange: flagged. Red: rejected. Hover over a plot for details.</p>
      <Show result={result}>{({ items }) => <PlotMap plots={items} />}</Show>
    </>
  );
}
