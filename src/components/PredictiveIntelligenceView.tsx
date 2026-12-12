import { useEffect, useState } from 'react';
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { CampusStateSnapshot, ResourceType, ZoneId } from '../../shared/types.ts';
import { api } from '../lib/api.ts';
import type { ForecastPayload } from '../lib/api.ts';
import { formatNum, formatShortUtc, formatSourceTag } from '../lib/format.ts';

interface PredictiveIntelligenceViewProps {
  snapshot: CampusStateSnapshot;
  initialZone?: ZoneId;
}

export function PredictiveIntelligenceView({ snapshot, initialZone = 'washroom' }: PredictiveIntelligenceViewProps) {
  const [zoneId, setZoneId] = useState<ZoneId>(initialZone);
  const [resource, setResource] = useState<ResourceType>('water');
  const [horizon, setHorizon] = useState<1 | 6 | 24>(24);
  const [data, setData] = useState<ForecastPayload | null>(null);
  const [loading, setLoading] = useState(true);

  const load = async () => {
    setLoading(true);
    try {
      const res = await api.getPredictions(zoneId, resource, horizon);
      setData(res);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [zoneId, resource, horizon, snapshot.totalReadings]);

  const forecast = data?.forecast;
  const chartData = (forecast?.points ?? []).map((p) => ({
    label: `${p.timestamp.slice(8, 10)}d ${p.hourLabel}`,
    timestamp: p.timestamp,
    actual: p.actualValue,
    predicted: p.predictedValue,
    bandRange: [p.lowerBound, p.upperBound] as [number, number],
    lower: p.lowerBound,
    upper: p.upperBound,
    dataKind: p.dataKind,
    earlyWarning: p.earlyWarning,
  }));

  const futurePoints = (forecast?.points ?? []).filter((p) => p.dataKind === 'predicted');
  const sumPredicted = futurePoints.reduce((s, p) => s + p.predictedValue, 0);
  const peakPredicted = futurePoints.length > 0 ? Math.max(...futurePoints.map((p) => p.predictedValue)) : 0;
  const unit = resource === 'electricity' ? 'kWh' : 'L';
  const strokeColor = resource === 'electricity' ? '#14213D' : '#FF6B5B';

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4 bg-[#14213D] text-[#F4EDE0] rounded-md px-5 py-4 border border-[#14213D]">
        <div>
          <h1 className="text-2xl font-semibold text-[#F4EDE0]">Predictive Intelligence</h1>
          <p className="mt-1 text-sm text-[#F4EDE0]/82">
            Campus Future Simulator projecting expected 1-hour, 6-hour, and 24-hour demand locally using cyclic-harmonic Ridge regression with 90% prediction bands.
          </p>
        </div>
        <div className="inline-flex bg-[#F4EDE0]/10 p-0.5 rounded border border-[#F4EDE0]/20">
          {([1, 6, 24] as const).map((h) => (
            <button
              key={h}
              type="button"
              onClick={() => setHorizon(h)}
              className={`px-3 py-1.5 text-xs font-medium rounded whitespace-nowrap ${
                horizon === h ? 'bg-[#FF6B5B] text-[#14213D] font-semibold' : 'text-[#F4EDE0]/82 hover:text-[#F4EDE0]'
              }`}
            >
              Next {h} {h === 1 ? 'Hour' : 'Hours'}
            </button>
          ))}
        </div>
      </div>

      {/* Controls & Holdout Error Strip */}
      <div className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex flex-wrap items-center gap-3">
          <select
            aria-label="Select forecast zone"
            value={zoneId}
            onChange={(e) => setZoneId(e.target.value as ZoneId)}
            className="px-2.5 py-1.5 bg-[#F4EDE0] border border-[#14213D]/30 rounded text-[#14213D]"
          >
            {snapshot.zones.map((z) => (
              <option key={z.zoneId} value={z.zoneId}>
                {z.code} · {z.name}
              </option>
            ))}
          </select>

          <div className="inline-flex bg-[#14213D]/[0.08] p-0.5 rounded border border-[#14213D]/14">
            <button
              type="button"
              onClick={() => setResource('electricity')}
              className={`px-3 py-1 rounded font-medium whitespace-nowrap ${
                resource === 'electricity' ? 'bg-[#14213D] text-[#F4EDE0]' : 'text-[#14213D]/78'
              }`}
            >
              Electricity (kWh)
            </button>
            <button
              type="button"
              onClick={() => setResource('water')}
              className={`px-3 py-1 rounded font-medium whitespace-nowrap ${
                resource === 'water' ? 'bg-[#14213D] text-[#F4EDE0]' : 'text-[#14213D]/78'
              }`}
            >
              Water (L)
            </button>
          </div>
        </div>

        {forecast && (
          <div className="font-mono tabular-nums text-[11px] text-[#14213D]/78">
            {forecast.modelType} · n={forecast.trainingSamples}
            {forecast.holdoutMae !== null ? ` · MAE ${formatNum(forecast.holdoutMae, 2)} ${unit}` : ''}
            {forecast.holdoutRmse !== null ? ` · RMSE ${formatNum(forecast.holdoutRmse, 2)} ${unit}` : ''}
          </div>
        )}
      </div>

      {/* Summary Readouts */}
      <div className="grid grid-cols-1 sm:grid-cols-3 bg-[#F4EDE0] border border-[#14213D]/22 rounded-md divide-y sm:divide-y-0 sm:divide-x divide-[#14213D]/14">
        <div className="px-5 py-4">
          <p className="text-xs text-[#14213D]/65">Projected {horizon}h Total · PREDICTED</p>
          <p className="mt-1 text-2xl font-mono font-semibold tabular-nums text-[#14213D]">
            {formatNum(sumPredicted, resource === 'electricity' ? 2 : 1)}
            <span className="text-xs font-normal text-[#14213D]/65 ml-1.5">{unit}</span>
          </p>
        </div>
        <div className="px-5 py-4">
          <p className="text-xs text-[#14213D]/65">Projected Peak Hour · PREDICTED</p>
          <p className="mt-1 text-2xl font-mono font-semibold tabular-nums text-[#14213D]">
            {formatNum(peakPredicted, resource === 'electricity' ? 2 : 1)}
            <span className="text-xs font-normal text-[#14213D]/65 ml-1.5">{unit}/h</span>
          </p>
        </div>
        <div className="px-5 py-4">
          <p className="text-xs text-[#14213D]/65">Campus Early Warnings</p>
          <p className="mt-1 text-2xl font-mono font-semibold tabular-nums text-[#14213D]">
            {data?.campusWarnings.length ?? 0}
            <span className="text-xs font-normal text-[#14213D]/65 ml-1.5">pre-alerts</span>
          </p>
          <p className="mt-0.5 text-[11px] text-[#14213D]/65">Not confirmed anomalies</p>
        </div>
      </div>

      {/* Main Forecast Envelope Chart */}
      <div className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md">
        <div className="px-5 py-3 border-b border-[#14213D]/14 flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-semibold text-[#14213D]">
            {forecast?.zoneName ?? 'Zone'} — Trailing 24h Recorded vs Next {horizon}h Forecast
          </span>
          <span className="text-[#14213D]/65">
            Solid line: recorded ({formatSourceTag('simulation')}/stored) · Dashed line: PREDICTED · Shaded band: 90% interval
          </span>
        </div>
        <div className="p-4 h-76">
          {loading ? (
            <div className="h-full flex items-center justify-center text-xs text-[#14213D]/65">Fitting local Ridge regression model...</div>
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={chartData} margin={{ top: 10, right: 20, left: 6, bottom: 6 }}>
                <CartesianGrid stroke="rgba(20, 33, 61, 0.14)" strokeDasharray="2 2" vertical={false} />
                <XAxis
                  dataKey="label"
                  tick={{ fontSize: 10.5, fill: 'rgba(20, 33, 61, 0.68)', fontFamily: 'IBM Plex Mono' }}
                  minTickGap={30}
                  stroke="rgba(20, 33, 61, 0.30)"
                />
                <YAxis
                  tick={{ fontSize: 10.5, fill: 'rgba(20, 33, 61, 0.68)', fontFamily: 'IBM Plex Mono' }}
                  stroke="rgba(20, 33, 61, 0.30)"
                  width={52}
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#F4EDE0',
                    borderColor: '#14213D',
                    borderRadius: '4px',
                    fontSize: '12px',
                    fontFamily: 'IBM Plex Mono, monospace',
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="upper"
                  name={`90% Upper (${unit})`}
                  stroke="none"
                  fill={strokeColor}
                  fillOpacity={0.11}
                  isAnimationActive={false}
                />
                <Area
                  type="monotone"
                  dataKey="lower"
                  name={`90% Lower (${unit})`}
                  stroke="none"
                  fill="#F4EDE0"
                  fillOpacity={1}
                  isAnimationActive={false}
                />
                <Line
                  type="monotone"
                  dataKey="predicted"
                  name={`Predicted (${unit})`}
                  stroke="rgba(20, 33, 61, 0.68)"
                  strokeWidth={1.7}
                  strokeDasharray="5 4"
                  dot={false}
                  isAnimationActive={false}
                />
                <Line
                  type="monotone"
                  dataKey="actual"
                  name={`Recorded (${unit})`}
                  stroke={strokeColor}
                  strokeWidth={2.2}
                  connectNulls={false}
                  isAnimationActive={false}
                  dot={(props) => {
                    const p = props.payload as { actual: number | null; earlyWarning: boolean; timestamp: string };
                    if (p.actual === null || !p.earlyWarning || props.cx === undefined || props.cy === undefined) {
                      return <g key={p.timestamp} />;
                    }
                    return <circle key={p.timestamp} cx={props.cx} cy={props.cy} r={4} fill="#FF6B5B" stroke="#14213D" strokeWidth={1.4} />;
                  }}
                />
              </ComposedChart>
            </ResponsiveContainer>
          )}
        </div>
      </div>

      {/* Campus-Wide Early Warning Register + Future Step Table */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        <section className="xl:col-span-6 bg-[#F4EDE0] border border-[#14213D]/22 rounded-md">
          <div className="px-5 py-3.5 border-b border-[#14213D]/14">
            <h2 className="text-sm font-semibold text-[#14213D]">Predictive Early Warning Register</h2>
            <p className="text-xs text-[#14213D]/65">
              Developing departures from forecasted expectation across all five zones. Predictions are early warnings, never confirmed anomalies.
            </p>
          </div>
          {!data || data.campusWarnings.length === 0 ? (
            <div className="p-5 text-xs text-[#14213D]">
              ● All ten monitored channels (5 zones × electricity/water) are currently tracking within their 90% forecast intervals.
            </div>
          ) : (
            <ul className="divide-y divide-[#14213D]/12">
              {data.campusWarnings.map((w) => (
                <li
                  key={w.id}
                  onClick={() => {
                    setZoneId(w.zoneId);
                    setResource(w.resourceType);
                  }}
                  className="px-5 py-4 hover:bg-[#14213D]/[0.05] cursor-pointer text-xs space-y-1.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-[#14213D]">
                      ▲ {w.zoneName} · {w.resourceType === 'electricity' ? 'Electricity' : 'Water'}
                    </span>
                    <span className="font-mono tabular-nums text-[#14213D]/65">z = {w.zScore.toFixed(2)} · {formatShortUtc(w.timestamp)} UTC</span>
                  </div>
                  <p className="font-mono text-[11px] text-[#14213D]/65">{w.classification}</p>
                  <p className="text-[#14213D]">{w.reason}</p>
                  <p className="text-[#14213D]/78">Preventative check: {w.preventativeCheck}</p>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="xl:col-span-6 bg-[#F4EDE0] border border-[#14213D]/22 rounded-md overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[#14213D]/14">
            <h2 className="text-sm font-semibold text-[#14213D]">Projected Schedule Table ({horizon}h Ahead)</h2>
            <p className="text-xs text-[#14213D]/65">Every row below is labelled PREDICTED and reflects expected bounds if current trend decays smoothly.</p>
          </div>
          <div className="max-h-80 overflow-y-auto">
            <table className="w-full text-xs border-collapse font-mono tabular-nums">
              <thead className="bg-[#14213D]/[0.04] border-b border-[#14213D]/22 text-[#14213D]/78 sticky top-0 font-sans">
                <tr>
                  <th className="py-2 px-3 text-left font-medium">Step</th>
                  <th className="py-2 px-3 text-left font-medium">Timestamp (UTC)</th>
                  <th className="py-2 px-3 text-right font-medium">Predicted</th>
                  <th className="py-2 px-3 text-right font-medium">90% Interval</th>
                  <th className="py-2 px-3 text-left font-medium">Flag</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#14213D]/12">
                {futurePoints.map((p) => (
                  <tr key={p.id}>
                    <td className="py-2 px-3 text-[#14213D]/65">+{p.horizonStep}h</td>
                    <td className="py-2 px-3 text-[#14213D]">{formatShortUtc(p.timestamp)}</td>
                    <td className="py-2 px-3 text-right font-medium text-[#14213D]">
                      {formatNum(p.predictedValue, resource === 'electricity' ? 2 : 1)} {unit}
                    </td>
                    <td className="py-2 px-3 text-right text-[#14213D]/65">
                      {formatNum(p.lowerBound, 1)} – {formatNum(p.upperBound, 1)}
                    </td>
                    <td className="py-2 px-3 font-sans">
                      {p.earlyWarning ? (
                        <span className="text-[#14213D] font-medium">▲ Elevated momentum</span>
                      ) : (
                        <span className="text-[#14213D]/65">PREDICTED</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  );
}
