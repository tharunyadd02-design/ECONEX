import { useEffect, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { RefreshCw } from 'lucide-react';
import type {
  CampusStateSnapshot,
  DataMiningResponse,
  DataSource,
  DayType,
  ResourceType,
  ZoneId,
} from '../../shared/types.ts';
import { api } from '../lib/api.ts';
import { formatNum, formatShortUtc } from '../lib/format.ts';

interface DataMiningLabViewProps {
  snapshot: CampusStateSnapshot;
}

type MiningSubTab = 'aggregations' | 'daytypes' | 'heatmap' | 'patterns';

const HEAT_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function heatFill(value: number, min: number, max: number, resource: ResourceType): string {
  const range = Math.max(0.01, max - min);
  const t = Math.max(0, Math.min(1, (value - min) / range));
  const elecRamp = ['rgba(20, 33, 61, 0.06)', 'rgba(20, 33, 61, 0.18)', 'rgba(20, 33, 61, 0.34)', 'rgba(20, 33, 61, 0.54)', 'rgba(20, 33, 61, 0.76)', '#14213D'];
  const waterRamp = ['rgba(255, 107, 91, 0.08)', 'rgba(255, 107, 91, 0.22)', 'rgba(255, 107, 91, 0.38)', 'rgba(255, 107, 91, 0.56)', 'rgba(255, 107, 91, 0.78)', '#FF6B5B'];
  const ramp = resource === 'electricity' ? elecRamp : waterRamp;
  const idx = Math.min(ramp.length - 1, Math.floor(t * ramp.length));
  return ramp[idx];
}

export function DataMiningLabView({ snapshot }: DataMiningLabViewProps) {
  const [subTab, setSubTab] = useState<MiningSubTab>('aggregations');
  const [granularity, setGranularity] = useState<'hourly' | 'daily' | 'weekly'>('daily');
  const [zoneId, setZoneId] = useState<ZoneId | 'all'>('all');
  const [dayType, setDayType] = useState<DayType | 'all'>('all');
  const [dataSource, setDataSource] = useState<DataSource | 'all'>('all');
  const [resourceType, setResourceType] = useState<ResourceType>('electricity');
  const [data, setData] = useState<DataMiningResponse | null>(null);
  const [runningAudit, setRunningAudit] = useState(false);

  const load = async () => {
    const res = await api.getMining({ granularity, zoneId, dayType, dataSource, resourceType });
    setData(res);
  };

  useEffect(() => {
    void load();
  }, [granularity, zoneId, dayType, dataSource, resourceType, snapshot.totalReadings]);

  const handleRunAudit = async () => {
    setRunningAudit(true);
    try {
      await api.runMiningAudit();
      await load();
    } finally {
      setRunningAudit(false);
    }
  };

  const unit = resourceType === 'electricity' ? 'kWh' : 'L';
  const color = resourceType === 'electricity' ? '#14213D' : '#FF6B5B';

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4 bg-[#14213D] text-[#F4EDE0] rounded-md px-5 py-4 border border-[#14213D]">
        <div>
          <h1 className="text-2xl font-semibold text-[#F4EDE0]">Data Mining Laboratory</h1>
          <p className="mt-1 text-sm text-[#F4EDE0]/82">
            Local validation, deduplication, IQR outlier flagging (outliers are preserved so genuine anomalies are never silently dropped), multi-granularity aggregation, per-occupant ratios, and recurring pattern discovery.
          </p>
        </div>
        <button
          type="button"
          disabled={runningAudit}
          onClick={handleRunAudit}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-[#14213D] bg-[#FF6B5B] rounded hover:bg-[#FF6B5B]/85 disabled:opacity-50 whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${runningAudit ? 'animate-spin' : ''}`} />
          <span>{runningAudit ? 'Auditing Pipeline...' : 'Run Cleaning & Mining Pass'}</span>
        </button>
      </div>

      {/* Pipeline Quality Audit Strip */}
      {data && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 bg-[#F4EDE0] border border-[#14213D]/22 rounded-md divide-y lg:divide-y-0 divide-x divide-[#14213D]/14 text-xs">
          <div className="px-4 py-3">
            <p className="text-[#14213D]/65">Raw Records</p>
            <p className="mt-1 text-lg font-mono font-semibold tabular-nums text-[#14213D]">{data.quality.totalRawRows}</p>
          </div>
          <div className="px-4 py-3">
            <p className="text-[#14213D]/65">Validated Unique</p>
            <p className="mt-1 text-lg font-mono font-semibold tabular-nums text-[#14213D]">{data.quality.validRows}</p>
          </div>
          <div className="px-4 py-3">
            <p className="text-[#14213D]/65">Invalid Rejected</p>
            <p className="mt-1 text-lg font-mono font-semibold tabular-nums text-[#14213D]">{data.quality.invalidOrMissingRejected}</p>
          </div>
          <div className="px-4 py-3">
            <p className="text-[#14213D]/65">Duplicates Flagged</p>
            <p className="mt-1 text-lg font-mono font-semibold tabular-nums text-[#14213D]">{data.quality.duplicatesFlagged}</p>
          </div>
          <div className="px-4 py-3">
            <p className="text-[#14213D]/65">Outliers Preserved</p>
            <p className="mt-1 text-lg font-mono font-semibold tabular-nums text-[#14213D]">{data.quality.outliersFlaggedPreserved}</p>
          </div>
          <div className="px-4 py-3">
            <p className="text-[#14213D]/65">Source Split (S/I/M)</p>
            <p className="mt-1 text-sm font-mono font-semibold tabular-nums text-[#14213D]">
              {data.quality.simulatedRows} / {data.quality.importedRows} / {data.quality.measuredRows}
            </p>
            <p className="text-[10px] font-mono text-[#14213D]/65">Pass {formatShortUtc(data.quality.lastRunAt)}</p>
          </div>
        </div>
      )}

      {/* Filter & Sub-tab Bar */}
      <div className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="inline-flex bg-[#14213D]/[0.08] p-0.5 rounded border border-[#14213D]/14 overflow-x-auto">
          {(
            [
              ['aggregations', 'Temporal Aggregations'],
              ['daytypes', 'Day-Type Profiles'],
              ['heatmap', 'Hour × Day Heatmap'],
              ['patterns', 'Repeated Patterns & Profiles'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setSubTab(id)}
              className={`px-3 py-1.5 rounded font-medium whitespace-nowrap ${
                subTab === id ? 'bg-[#14213D] text-[#F4EDE0]' : 'text-[#14213D]/78 hover:text-[#14213D]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Filter zone"
            value={zoneId}
            onChange={(e) => setZoneId(e.target.value as ZoneId | 'all')}
            className="px-2.5 py-1.5 bg-[#F4EDE0] border border-[#14213D]/30 rounded text-[#14213D]"
          >
            <option value="all">All Five Zones</option>
            {snapshot.zones.map((z) => (
              <option key={z.zoneId} value={z.zoneId}>
                {z.code} · {z.name}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter day type"
            value={dayType}
            onChange={(e) => setDayType(e.target.value as DayType | 'all')}
            className="px-2.5 py-1.5 bg-[#F4EDE0] border border-[#14213D]/30 rounded text-[#14213D]"
          >
            <option value="all">All Day Types</option>
            <option value="weekday">Weekday</option>
            <option value="weekend">Weekend</option>
            <option value="holiday">Holiday</option>
          </select>

          <select
            aria-label="Filter data source"
            value={dataSource}
            onChange={(e) => setDataSource(e.target.value as DataSource | 'all')}
            className="px-2.5 py-1.5 bg-[#F4EDE0] border border-[#14213D]/30 rounded text-[#14213D]"
          >
            <option value="all">All Sources</option>
            <option value="simulation">Simulated only</option>
            <option value="imported">Imported only</option>
            <option value="measured">Measured only</option>
          </select>

          <div className="inline-flex bg-[#14213D]/[0.08] p-0.5 rounded border border-[#14213D]/14">
            <button
              type="button"
              onClick={() => setResourceType('electricity')}
              className={`px-2.5 py-1 rounded font-medium ${resourceType === 'electricity' ? 'bg-[#14213D] text-[#F4EDE0]' : 'text-[#14213D]/78'}`}
            >
              kWh
            </button>
            <button
              type="button"
              onClick={() => setResourceType('water')}
              className={`px-2.5 py-1 rounded font-medium ${resourceType === 'water' ? 'bg-[#14213D] text-[#F4EDE0]' : 'text-[#14213D]/78'}`}
            >
              Litres
            </button>
          </div>
        </div>
      </div>

      {!data ? (
        <div className="p-8 text-xs text-[#14213D]/65">Running aggregation queries...</div>
      ) : (
        <>
          {subTab === 'aggregations' && (
            <div className="space-y-5">
              <div className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md">
                <div className="px-5 py-3 border-b border-[#14213D]/14 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-[#14213D]">
                    Aggregated {resourceType === 'electricity' ? 'Electricity' : 'Water'} Consumption ({granularity})
                  </span>
                  <div className="inline-flex bg-[#14213D]/[0.08] p-0.5 rounded border border-[#14213D]/14">
                    {(['hourly', 'daily', 'weekly'] as const).map((g) => (
                      <button
                        key={g}
                        type="button"
                        onClick={() => setGranularity(g)}
                        className={`px-2.5 py-1 rounded capitalize font-medium ${
                          granularity === g ? 'bg-[#14213D] text-[#F4EDE0]' : 'text-[#14213D]/78'
                        }`}
                      >
                        {g}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="p-4 h-72">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={data.timeBuckets} margin={{ top: 8, right: 16, left: 6, bottom: 4 }}>
                      <CartesianGrid stroke="rgba(20, 33, 61, 0.14)" strokeDasharray="2 2" vertical={false} />
                      <XAxis dataKey="label" tick={{ fontSize: 10.5, fill: 'rgba(20, 33, 61, 0.68)', fontFamily: 'IBM Plex Mono' }} minTickGap={22} stroke="rgba(20, 33, 61, 0.30)" />
                      <YAxis tick={{ fontSize: 10.5, fill: 'rgba(20, 33, 61, 0.68)', fontFamily: 'IBM Plex Mono' }} stroke="rgba(20, 33, 61, 0.30)" width={54} />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: '#F4EDE0',
                          borderColor: '#14213D',
                          borderRadius: '4px',
                          fontSize: '12px',
                          fontFamily: 'IBM Plex Mono, monospace',
                        }}
                      />
                      <Bar
                        dataKey={resourceType === 'electricity' ? 'electricityKwh' : 'waterLitres'}
                        name={`Total (${unit})`}
                        fill={color}
                        radius={[2, 2, 0, 0]}
                        isAnimationActive={false}
                      />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>

              <div className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md overflow-hidden">
                <div className="px-5 py-3 border-b border-[#14213D]/14">
                  <h2 className="text-sm font-semibold text-[#14213D]">Zone Totals &amp; Per-Occupant Normalization</h2>
                  <p className="text-xs text-[#14213D]/65">
                    Consumption per simulated occupant is computed strictly on readings where occupancy &gt; 0 (otherwise displayed as N/A).
                  </p>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs border-collapse font-mono tabular-nums">
                    <thead className="bg-[#14213D]/[0.04] border-b border-[#14213D]/22 text-[#14213D]/78 font-sans">
                      <tr>
                        <th className="py-2.5 px-3 text-left font-medium">Zone</th>
                        <th className="py-2.5 px-3 text-right font-medium">Rows</th>
                        <th className="py-2.5 px-3 text-right font-medium">Total kWh</th>
                        <th className="py-2.5 px-3 text-right font-medium">Peak kWh</th>
                        <th className="py-2.5 px-3 text-right font-medium">kWh / Occ</th>
                        <th className="py-2.5 px-3 text-right font-medium">Off-Hrs kWh %</th>
                        <th className="py-2.5 px-3 text-right font-medium">Total L</th>
                        <th className="py-2.5 px-3 text-right font-medium">Peak L</th>
                        <th className="py-2.5 px-3 text-right font-medium">L / Occ</th>
                        <th className="py-2.5 px-3 text-right font-medium">Off-Hrs L %</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#14213D]/12">
                      {data.zoneAggregates.map((row) => (
                        <tr key={row.zoneId} className="hover:bg-[#14213D]/[0.05]">
                          <td className="py-2.5 px-3 font-sans font-medium text-[#14213D]">{row.zoneName}</td>
                          <td className="py-2.5 px-3 text-right text-[#14213D]/65">{row.readingCount}</td>
                          <td className="py-2.5 px-3 text-right text-[#14213D]">{formatNum(row.totalElectricityKwh, 2)}</td>
                          <td className="py-2.5 px-3 text-right text-[#14213D]/78">{formatNum(row.peakElectricityKwh, 2)}</td>
                          <td className="py-2.5 px-3 text-right text-[#14213D]">{row.kwhPerOccupant !== null ? formatNum(row.kwhPerOccupant, 3) : 'N/A'}</td>
                          <td className="py-2.5 px-3 text-right text-[#14213D]/78">{formatNum(row.offHoursElectricitySharePct, 1)}%</td>
                          <td className="py-2.5 px-3 text-right text-[#14213D]">{formatNum(row.totalWaterLitres, 1)}</td>
                          <td className="py-2.5 px-3 text-right text-[#14213D]/78">{formatNum(row.peakWaterLitres, 1)}</td>
                          <td className="py-2.5 px-3 text-right text-[#14213D]">{row.litresPerOccupant !== null ? formatNum(row.litresPerOccupant, 2) : 'N/A'}</td>
                          <td className="py-2.5 px-3 text-right text-[#14213D]/78">{formatNum(row.offHoursWaterSharePct, 1)}%</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {subTab === 'daytypes' && (
            <div className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md">
              <div className="px-5 py-3.5 border-b border-[#14213D]/14">
                <h2 className="text-sm font-semibold text-[#14213D]">Weekday vs Weekend vs Holiday Diurnal Profile ({unit})</h2>
                <p className="text-xs text-[#14213D]/65">
                  Mean hourly load grouped by day type. Switch the Live Virtual Campus day-type override to Holiday and emit ticks (or import holiday rows) to populate the holiday series.
                </p>
              </div>
              <div className="p-4 h-80">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={data.dayTypeProfiles} margin={{ top: 10, right: 20, left: 6, bottom: 6 }}>
                    <CartesianGrid stroke="rgba(20, 33, 61, 0.14)" strokeDasharray="2 2" vertical={false} />
                    <XAxis dataKey="hourLabel" tick={{ fontSize: 10.5, fill: 'rgba(20, 33, 61, 0.68)', fontFamily: 'IBM Plex Mono' }} stroke="rgba(20, 33, 61, 0.30)" />
                    <YAxis tick={{ fontSize: 10.5, fill: 'rgba(20, 33, 61, 0.68)', fontFamily: 'IBM Plex Mono' }} stroke="rgba(20, 33, 61, 0.30)" width={54} />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#F4EDE0',
                        borderColor: '#14213D',
                        borderRadius: '4px',
                        fontSize: '12px',
                        fontFamily: 'IBM Plex Mono, monospace',
                      }}
                    />
                    <Legend wrapperStyle={{ fontSize: '12px' }} />
                    <Line type="monotone" dataKey="weekday" name={`Weekday mean (${unit})`} stroke={color} strokeWidth={2.2} dot={false} isAnimationActive={false} />
                    <Line type="monotone" dataKey="weekend" name={`Weekend mean (${unit})`} stroke="rgba(20, 33, 61, 0.58)" strokeWidth={2} strokeDasharray="5 4" dot={false} isAnimationActive={false} />
                    <Line type="monotone" dataKey="holiday" name={`Holiday mean (${unit})`} stroke="#FF6B5B" strokeWidth={2} dot={{ r: 3 }} connectNulls isAnimationActive={false} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}

          {subTab === 'heatmap' && (
            <div className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md p-5 space-y-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-[#14213D]">Day-of-Week × Hour Intensity Matrix ({data.heatmap.unit})</h2>
                  <p className="text-xs text-[#14213D]/65">Hover any cell to read exact mean intensity and sample count across the 24-hour cycle.</p>
                </div>
                <div className="flex items-center gap-2 text-[11px] font-mono tabular-nums text-[#14213D]/78">
                  <span>{formatNum(data.heatmap.min, 1)}</span>
                  <div className="flex h-3 w-28 border border-[#14213D]/30">
                    {[0, 0.2, 0.4, 0.6, 0.8, 1].map((t) => (
                      <div
                        key={t}
                        className="flex-1"
                        style={{ backgroundColor: heatFill(data.heatmap.min + t * (data.heatmap.max - data.heatmap.min), data.heatmap.min, data.heatmap.max, resourceType) }}
                      />
                    ))}
                  </div>
                  <span>{formatNum(data.heatmap.mid, 1)}</span>
                  <span aria-hidden="true">·</span>
                  <span>{formatNum(data.heatmap.max, 1)} {data.heatmap.unit}</span>
                </div>
              </div>

              <div className="overflow-x-auto">
                <svg viewBox="0 0 790 228" className="w-full min-w-[640px] h-auto block">
                  {Array.from({ length: 24 }, (_, h) => (
                    <text
                      key={h}
                      x={56 + h * 30 + 14}
                      y={16}
                      textAnchor="middle"
                      fill="rgba(20, 33, 61, 0.68)"
                      fontSize="9.5"
                      fontFamily="IBM Plex Mono, monospace"
                    >
                      {String(h).padStart(2, '0')}
                    </text>
                  ))}
                  {HEAT_DAYS.map((dayName, rIdx) => (
                    <g key={dayName}>
                      <text x={44} y={26 + rIdx * 28 + 16} textAnchor="end" fill="#14213D" fontSize="11" fontFamily="IBM Plex Mono, monospace">
                        {dayName}
                      </text>
                      {Array.from({ length: 24 }, (_, h) => {
                        const cell = data.heatmap.cells.find((c) => c.dayName === dayName && c.hour === h);
                        const val = cell?.value ?? 0;
                        const hasData = (cell?.count ?? 0) > 0;
                        return (
                          <rect
                            key={h}
                            x={56 + h * 30}
                            y={26 + rIdx * 28}
                            width={28}
                            height={26}
                            rx="1.5"
                            fill={hasData ? heatFill(val, data.heatmap.min, data.heatmap.max, resourceType) : 'rgba(20, 33, 61, 0.04)'}
                            stroke="#F4EDE0"
                            strokeWidth="1"
                          >
                            <title>
                              {dayName} {String(h).padStart(2, '0')}:00 UTC — {hasData ? `${formatNum(val, 2)} ${data.heatmap.unit} (n=${cell?.count})` : 'No samples'}
                            </title>
                          </rect>
                        );
                      })}
                    </g>
                  ))}
                </svg>
              </div>
            </div>
          )}

          {subTab === 'patterns' && (
            <div className="space-y-5">
              <div className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md overflow-hidden">
                <div className="px-5 py-3 border-b border-[#14213D]/14">
                  <h2 className="text-sm font-semibold text-[#14213D]">Repeated Unusual Consumption Clusters</h2>
                  <p className="text-xs text-[#14213D]/65">Anomaly events occurring ≥ 2 times inside the same zone, day type, and 4-hour time window.</p>
                </div>
                {data.repeatedPatterns.length === 0 ? (
                  <p className="p-5 text-xs text-[#14213D]/65">No repeated multi-occurrence clusters detected under current filters.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs border-collapse">
                      <thead className="bg-[#14213D]/[0.04] border-b border-[#14213D]/22 text-[#14213D]/78">
                        <tr>
                          <th className="py-2.5 px-3 text-left font-medium">Zone</th>
                          <th className="py-2.5 px-3 text-left font-medium">Resource</th>
                          <th className="py-2.5 px-3 text-left font-medium">Day Type</th>
                          <th className="py-2.5 px-3 text-left font-medium">Window</th>
                          <th className="py-2.5 px-3 text-right font-medium">Count</th>
                          <th className="py-2.5 px-3 text-right font-medium">Mean Obs / Exp</th>
                          <th className="py-2.5 px-3 text-right font-medium">Mean Excess</th>
                          <th className="py-2.5 px-3 text-left font-medium">Dominant Fingerprint</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#14213D]/12">
                        {data.repeatedPatterns.map((p) => (
                          <tr key={p.id}>
                            <td className="py-2.5 px-3 font-medium text-[#14213D]">{p.zoneName}</td>
                            <td className="py-2.5 px-3 capitalize">{p.resourceType}</td>
                            <td className="py-2.5 px-3 capitalize">{p.dayType}</td>
                            <td className="py-2.5 px-3 font-mono tabular-nums">{p.hourWindow}</td>
                            <td className="py-2.5 px-3 font-mono tabular-nums text-right font-semibold">{p.occurrences}</td>
                            <td className="py-2.5 px-3 font-mono tabular-nums text-right">{p.meanObserved} / {p.meanExpected} {p.unit}</td>
                            <td className="py-2.5 px-3 font-mono tabular-nums text-right text-[#14213D]">+{p.meanExcessPct}%</td>
                            <td className="py-2.5 px-3 text-[#14213D]/85">{p.dominantFingerprint}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              <div className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md overflow-hidden">
                <div className="px-5 py-3 border-b border-[#14213D]/14">
                  <h2 className="text-sm font-semibold text-[#14213D]">Compiled Historical Baseline Profiles</h2>
                </div>
                <div className="overflow-x-auto max-h-72">
                  <table className="w-full text-xs border-collapse font-mono tabular-nums">
                    <thead className="bg-[#14213D]/[0.04] border-b border-[#14213D]/22 text-[#14213D]/78 font-sans sticky top-0">
                      <tr>
                        <th className="py-2 px-3 text-left font-medium">Zone</th>
                        <th className="py-2 px-3 text-left font-medium">Day Type</th>
                        <th className="py-2 px-3 text-left font-medium">Period</th>
                        <th className="py-2 px-3 text-right font-medium">Elec Mean ± Std (kWh)</th>
                        <th className="py-2 px-3 text-right font-medium">Water Mean ± Std (L)</th>
                        <th className="py-2 px-3 text-right font-medium">Mean Occ.</th>
                        <th className="py-2 px-3 text-right font-medium">Samples</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#14213D]/12">
                      {data.baselineProfiles.map((b, i) => (
                        <tr key={i}>
                          <td className="py-2 px-3 font-sans font-medium text-[#14213D]">{b.zoneName}</td>
                          <td className="py-2 px-3 font-sans capitalize">{b.dayType}</td>
                          <td className="py-2 px-3 font-sans">{b.period === 'operating' ? 'Operating / Event' : 'Off-Hours / Standby'}</td>
                          <td className="py-2 px-3 text-right">{formatNum(b.meanElectricityKwh, 2)} ± {formatNum(b.stdElectricityKwh, 2)}</td>
                          <td className="py-2 px-3 text-right">{formatNum(b.meanWaterLitres, 1)} ± {formatNum(b.stdWaterLitres, 1)}</td>
                          <td className="py-2 px-3 text-right">{formatNum(b.meanOccupancy, 1)}</td>
                          <td className="py-2 px-3 text-right text-[#14213D]/65">{b.sampleCount}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
