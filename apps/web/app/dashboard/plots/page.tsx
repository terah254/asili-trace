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
const PADDING = 48;
const COLOURS: Record<string, string> = { ok: '#12a150', flagged: '#f08a24', rejected: '#d62846' };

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
  const spanX = Math.max((maxLon - minLon) * squash, 1e-5);
  const spanY = Math.max(maxLat - minLat, 1e-5);
  const scale = Math.min((WIDTH - 2 * PADDING) / spanX, (HEIGHT - 2 * PADDING) / spanY);
  // Centres the plots, whichever way they spread.
  const left = (WIDTH - (maxLon - minLon) * squash * scale) / 2;
  const bottom = (HEIGHT - (maxLat - minLat) * scale) / 2;
  const x = (lon: number) => left + (lon - minLon) * squash * scale;
  const y = (lat: number) => HEIGHT - bottom - (lat - minLat) * scale;
  return (
    <svg
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      className="plot-map"
      role="img"
      aria-label={`Map of ${plots.length} plots`}
    >
      <defs>
        <pattern id="plot-grid" width="40" height="40" patternUnits="userSpaceOnUse">
          <path d="M40 0H0V40" fill="none" stroke="#e6dcc9" strokeWidth={1} />
        </pattern>
      </defs>
      <rect width={WIDTH} height={HEIGHT} fill="url(#plot-grid)" />
      {plots.map((plot) => {
        const colour = COLOURS[plot.status] ?? '#555';
        const title = `${plot.crop}, ${plot.status}${plot.areaHa ? `, ${Number(plot.areaHa).toFixed(2)} ha` : ', point'}`;
        return plot.geometry.type === 'Point' ? (
          <circle
            key={plot.id}
            className="plot"
            cx={x(plot.geometry.coordinates[0])}
            cy={y(plot.geometry.coordinates[1])}
            r={8}
            fill={colour}
            fillOpacity={0.9}
            stroke="#fff"
            strokeWidth={2.5}
          >
            <title>{title}</title>
          </circle>
        ) : (
          <polygon
            key={plot.id}
            className="plot"
            points={(plot.geometry.coordinates[0] ?? [])
              .map(([lon, lat]) => `${x(lon)},${y(lat)}`)
              .join(' ')}
            fill={colour}
            fillOpacity={0.4}
            stroke={colour}
            strokeWidth={2.5}
            strokeLinejoin="round"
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
      <p>Each plot is drawn from its own coordinates. Hover over a plot for details.</p>
      <ul className="legend" aria-label="Colours">
        <li className="pill accent-leaf">Green: no problems</li>
        <li className="pill accent-sun">Orange: flagged</li>
        <li className="pill accent-cherry">Red: rejected</li>
      </ul>
      <Show result={result}>{({ items }) => <PlotMap plots={items} />}</Show>
    </>
  );
}
