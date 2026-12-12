import { useEffect, useState } from 'react';
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Save } from 'lucide-react';
import type {
  CampusStateSnapshot,
  RedistributionPlan,
  SavedDecisionScenario,
  WhatIfInput,
  WhatIfResult,
  ZoneId,
} from '../../shared/types.ts';
import { api } from '../lib/api.ts';
import { formatNum, formatShortUtc } from '../lib/format.ts';

interface DecisionLabViewProps {
  snapshot: CampusStateSnapshot;
  onNotice: (msg: string) => void;
}

const DEFAULT_INPUT: WhatIfInput = {
  name: 'Balanced Off-Hours Setback',
  zoneId: 'all',
  operatingStartHour: 8,
  operatingEndHour: 18,
  occupancyScalePct: 100,
  idleHvacLightingReductionPct: 50,
  overnightLabSleepPct: 45,
  waterFlowRestrictorPct: 20,
  electricityRatePerKwh: 0.14,
  waterRatePerKl: 1.85,
  emissionFactorKgPerKwh: 0.42,
  horizonDays: 30,
};

export function DecisionLabView({ snapshot, onNotice }: DecisionLabViewProps) {
  const [mode, setMode] = useState<'whatif' | 'redistribution'>('whatif');
  const [input, setInput] = useState<WhatIfInput>(DEFAULT_INPUT);
  const [chartChannel, setChartChannel] = useState<'electricity' | 'water'>('electricity');
  const [result, setResult] = useState<WhatIfResult | null>(null);
  const [saved, setSaved] = useState<SavedDecisionScenario[]>([]);
  const [redistribution, setRedistribution] = useState<RedistributionPlan | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      api
        .runWhatIf(input)
        .then((res) => {
          if (active) setResult(res);
        })
        .catch(() => {});
    }, 90);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [input, snapshot.totalReadings]);

  useEffect(() => {
    api.getSavedScenarios().then((r) => setSaved(r.scenarios)).catch(() => {});
    api.getRedistribution(input.electricityRatePerKwh).then(setRedistribution).catch(() => {});
  }, [snapshot.totalReadings, input.electricityRatePerKwh]);

  const handleSave = async () => {
    setSaving(true);
    try {
      const res = await api.saveScenario(input);
      setSaved(res.scenarios);
      onNotice(`Saved decision scenario "${res.saved.name}" to local SQLite.`);
    } finally {
      setSaving(false);
    }
  };

  const loadSaved = (item: SavedDecisionScenario) => {
    try {
      const parsed = JSON.parse(item.inputJson) as WhatIfInput;
      setInput(parsed);
      setMode('whatif');
    } catch {
      // ignore malformed snapshot
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4 bg-[#14213D] text-[#F4EDE0] rounded-md px-5 py-4 border border-[#14213D]">
        <div>
          <h1 className="text-2xl font-semibold text-[#F4EDE0]">AI Decision Laboratory</h1>
          <p className="mt-1 text-sm text-[#F4EDE0]/82">
            Test operating-hour changes, occupancy scaling, equipment setbacks, and schedule redistribution against the stored campus baseline. Protected safety floors remain enforced for server racks, refrigeration, ventilation, and washroom sanitation.
          </p>
        </div>

        <div className="inline-flex bg-[#F4EDE0]/10 p-0.5 rounded border border-[#F4EDE0]/20">
          <button
            type="button"
            onClick={() => setMode('whatif')}
            className={`px-3 py-1.5 text-xs font-medium rounded whitespace-nowrap ${
              mode === 'whatif' ? 'bg-[#FF6B5B] text-[#14213D] font-semibold' : 'text-[#F4EDE0]/82 hover:text-[#F4EDE0]'
            }`}
          >
            What-If Simulator
          </button>
          <button
            type="button"
            onClick={() => setMode('redistribution')}
            className={`px-3 py-1.5 text-xs font-medium rounded whitespace-nowrap ${
              mode === 'redistribution' ? 'bg-[#FF6B5B] text-[#14213D] font-semibold' : 'text-[#F4EDE0]/82 hover:text-[#F4EDE0]'
            }`}
          >
            Resource Redistribution
          </button>
        </div>
      </div>

      {mode === 'whatif' ? (
        <div className="space-y-6">
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
            {/* Parameter Control Column */}
            <section className="xl:col-span-4 bg-[#F4EDE0] border border-[#14213D]/22 rounded-md p-5 space-y-4 text-xs">
              <div>
                <h2 className="text-sm font-semibold text-[#14213D]">Policy Parameters</h2>
                <p className="text-[#14213D]/65 mt-0.5">Adjust controls to recalculate baseline vs proposed outcomes immediately.</p>
              </div>

              <div className="space-y-1">
                <label htmlFor="scn-name" className="text-[#14213D]/78 font-medium block">Scenario label</label>
                <input
                  id="scn-name"
                  type="text"
                  value={input.name}
                  onChange={(e) => setInput({ ...input, name: e.target.value })}
                  className="w-full px-2.5 py-1.5 border border-[#14213D]/30 rounded text-[#14213D]"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label htmlFor="scn-zone" className="text-[#14213D]/78 font-medium block">Target scope</label>
                  <select
                    id="scn-zone"
                    value={input.zoneId}
                    onChange={(e) => setInput({ ...input, zoneId: e.target.value as ZoneId | 'all' })}
                    className="w-full px-2.5 py-1.5 border border-[#14213D]/30 rounded bg-[#F4EDE0] text-[#14213D]"
                  >
                    <option value="all">All 5 Zones</option>
                    {snapshot.zones.map((z) => (
                      <option key={z.zoneId} value={z.zoneId}>
                        {z.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1">
                  <label htmlFor="scn-horizon" className="text-[#14213D]/78 font-medium block">Horizon</label>
                  <select
                    id="scn-horizon"
                    value={input.horizonDays}
                    onChange={(e) => setInput({ ...input, horizonDays: Number(e.target.value) as 1 | 7 | 30 })}
                    className="w-full px-2.5 py-1.5 border border-[#14213D]/30 rounded bg-[#F4EDE0] text-[#14213D]"
                  >
                    <option value={1}>24 Hours (1 day)</option>
                    <option value={7}>Weekly (7 days)</option>
                    <option value={30}>Monthly (30 days)</option>
                  </select>
                </div>
              </div>

              <div className="space-y-1">
                <div className="flex justify-between">
                  <label htmlFor="rng-start" className="text-[#14213D]/78">Operating start hour</label>
                  <span className="font-mono tabular-nums text-[#14213D]">{String(input.operatingStartHour).padStart(2, '0')}:00</span>
                </div>
                <input
                  id="rng-start"
                  type="range"
                  min={5}
                  max={14}
                  value={input.operatingStartHour}
                  onChange={(e) => {
                    const start = Number(e.target.value);
                    setInput({ ...input, operatingStartHour: start, operatingEndHour: Math.max(start + 2, input.operatingEndHour) });
                  }}
                  className="w-full"
                />
              </div>

              <div className="space-y-1">
                <div className="flex justify-between">
                  <label htmlFor="rng-end" className="text-[#14213D]/78">Operating end hour</label>
                  <span className="font-mono tabular-nums text-[#14213D]">{String(input.operatingEndHour).padStart(2, '0')}:00</span>
                </div>
                <input
                  id="rng-end"
                  type="range"
                  min={input.operatingStartHour + 2}
                  max={22}
                  value={input.operatingEndHour}
                  onChange={(e) => setInput({ ...input, operatingEndHour: Number(e.target.value) })}
                  className="w-full"
                />
              </div>

              <div className="space-y-1">
                <div className="flex justify-between">
                  <label htmlFor="rng-occ" className="text-[#14213D]/78">Simulated occupancy scaling</label>
                  <span className="font-mono tabular-nums text-[#14213D]">{input.occupancyScalePct}%</span>
                </div>
                <input
                  id="rng-occ"
                  type="range"
                  min={50}
                  max={150}
                  step={5}
                  value={input.occupancyScalePct}
                  onChange={(e) => setInput({ ...input, occupancyScalePct: Number(e.target.value) })}
                  className="w-full"
                />
              </div>

              <div className="space-y-1">
                <div className="flex justify-between">
                  <label htmlFor="rng-idle" className="text-[#14213D]/78">Idle HVAC &amp; lighting setback</label>
                  <span className="font-mono tabular-nums text-[#14213D]">{input.idleHvacLightingReductionPct}%</span>
                </div>
                <input
                  id="rng-idle"
                  type="range"
                  min={0}
                  max={75}
                  step={5}
                  value={input.idleHvacLightingReductionPct}
                  onChange={(e) => setInput({ ...input, idleHvacLightingReductionPct: Number(e.target.value) })}
                  className="w-full"
                />
              </div>

              <div className="space-y-1">
                <div className="flex justify-between">
                  <label htmlFor="rng-lab" className="text-[#14213D]/78">Lab overnight workstation sleep</label>
                  <span className="font-mono tabular-nums text-[#14213D]">{input.overnightLabSleepPct}%</span>
                </div>
                <input
                  id="rng-lab"
                  type="range"
                  min={0}
                  max={60}
                  step={5}
                  value={input.overnightLabSleepPct}
                  onChange={(e) => setInput({ ...input, overnightLabSleepPct: Number(e.target.value) })}
                  className="w-full"
                />
              </div>

              <div className="space-y-1">
                <div className="flex justify-between">
                  <label htmlFor="rng-water" className="text-[#14213D]/78">Low-flow water fixture efficiency</label>
                  <span className="font-mono tabular-nums text-[#14213D]">{input.waterFlowRestrictorPct}%</span>
                </div>
                <input
                  id="rng-water"
                  type="range"
                  min={0}
                  max={40}
                  step={2}
                  value={input.waterFlowRestrictorPct}
                  onChange={(e) => setInput({ ...input, waterFlowRestrictorPct: Number(e.target.value) })}
                  className="w-full"
                />
              </div>

              <div className="pt-3 border-t border-[#14213D]/14 grid grid-cols-3 gap-2">
                <div>
                  <label htmlFor="rate-e" className="text-[11px] text-[#14213D]/65 block">$/kWh</label>
                  <input
                    id="rate-e"
                    type="number"
                    step="0.01"
                    min="0.01"
                    value={input.electricityRatePerKwh}
                    onChange={(e) => setInput({ ...input, electricityRatePerKwh: Number(e.target.value) || 0.14 })}
                    className="mt-1 w-full px-2 py-1 font-mono tabular-nums border border-[#14213D]/30 rounded"
                  />
                </div>
                <div>
                  <label htmlFor="rate-w" className="text-[11px] text-[#14213D]/65 block">$/1,000 L</label>
                  <input
                    id="rate-w"
                    type="number"
                    step="0.05"
                    min="0.1"
                    value={input.waterRatePerKl}
                    onChange={(e) => setInput({ ...input, waterRatePerKl: Number(e.target.value) || 1.85 })}
                    className="mt-1 w-full px-2 py-1 font-mono tabular-nums border border-[#14213D]/30 rounded"
                  />
                </div>
                <div>
                  <label htmlFor="rate-co2" className="text-[11px] text-[#14213D]/65 block">kg CO₂/kWh</label>
                  <input
                    id="rate-co2"
                    type="number"
                    step="0.02"
                    min="0.02"
                    value={input.emissionFactorKgPerKwh}
                    onChange={(e) => setInput({ ...input, emissionFactorKgPerKwh: Number(e.target.value) || 0.42 })}
                    className="mt-1 w-full px-2 py-1 font-mono tabular-nums border border-[#14213D]/30 rounded"
                  />
                </div>
              </div>

              <button
                type="button"
                disabled={saving}
                onClick={handleSave}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 font-semibold text-[#14213D] bg-[#FF6B5B] rounded hover:bg-[#FF6B5B]/85 disabled:opacity-50"
              >
                <Save className="w-3.5 h-3.5" />
                <span>{saving ? 'Saving Snapshot...' : 'Save Scenario Snapshot'}</span>
              </button>
            </section>

            {/* Outcome Comparison Column */}
            <div className="xl:col-span-8 space-y-5">
              {result && (
                <>
                  <div className="grid grid-cols-2 lg:grid-cols-4 bg-[#F4EDE0] border border-[#14213D]/22 rounded-md divide-y lg:divide-y-0 divide-x divide-[#14213D]/14">
                    <div className="px-4 py-4">
                      <p className="text-xs text-[#14213D]/65">Electricity Delta ({result.horizonDays}d)</p>
                      <p className={`mt-1 text-xl font-mono font-semibold tabular-nums ${result.savedElectricityKwh >= 0 ? 'text-[#14213D]' : 'text-[#14213D]'}`}>
                        {result.savedElectricityKwh >= 0 ? '−' : '+'}
                        {formatNum(Math.abs(result.savedElectricityKwh), 1)}
                        <span className="text-xs font-normal text-[#14213D]/65 ml-1">kWh</span>
                      </p>
                      <p className="text-[11px] font-mono text-[#14213D]/65">{formatNum(result.electricitySavingsPct, 1)}% · ESTIMATED</p>
                    </div>
                    <div className="px-4 py-4">
                      <p className="text-xs text-[#14213D]/65">Water Delta ({result.horizonDays}d)</p>
                      <p className={`mt-1 text-xl font-mono font-semibold tabular-nums ${result.savedWaterLitres >= 0 ? 'text-[#14213D]' : 'text-[#14213D]'}`}>
                        {result.savedWaterLitres >= 0 ? '−' : '+'}
                        {formatNum(Math.abs(result.savedWaterLitres), 0)}
                        <span className="text-xs font-normal text-[#14213D]/65 ml-1">L</span>
                      </p>
                      <p className="text-[11px] font-mono text-[#14213D]/65">{formatNum(result.waterSavingsPct, 1)}% · ESTIMATED</p>
                    </div>
                    <div className="px-4 py-4">
                      <p className="text-xs text-[#14213D]/65">Estimated Cost Savings</p>
                      <p className={`mt-1 text-xl font-mono font-semibold tabular-nums ${result.estimatedCostSavings >= 0 ? 'text-[#14213D]' : 'text-[#14213D]'}`}>
                        ${formatNum(result.estimatedCostSavings, 2)}
                      </p>
                      <p className="text-[11px] font-mono text-[#14213D]/65">
                        ${formatNum(result.baselineCost, 0)} → ${formatNum(result.proposedCost, 0)}
                      </p>
                    </div>
                    <div className="px-4 py-4">
                      <p className="text-xs text-[#14213D]/65">Est. CO₂e Avoided</p>
                      <p className="mt-1 text-xl font-mono font-semibold tabular-nums text-[#14213D]">
                        {formatNum(result.estimatedCo2AvoidedKg, 1)}
                        <span className="text-xs font-normal text-[#14213D]/65 ml-1">kg</span>
                      </p>
                      <p className="text-[11px] font-mono text-[#14213D]/65">Factor {input.emissionFactorKgPerKwh} kg/kWh</p>
                    </div>
                  </div>

                  <div className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md">
                    <div className="px-5 py-3 border-b border-[#14213D]/14 flex items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-[#14213D]">Typical 24-Hour Curve: Baseline vs Proposed ({result.label})</span>
                      <div className="inline-flex bg-[#14213D]/[0.08] p-0.5 rounded border border-[#14213D]/14">
                        <button
                          type="button"
                          onClick={() => setChartChannel('electricity')}
                          className={`px-2.5 py-1 rounded font-medium ${chartChannel === 'electricity' ? 'bg-[#14213D] text-[#F4EDE0]' : 'text-[#14213D]/78'}`}
                        >
                          Electricity (kWh)
                        </button>
                        <button
                          type="button"
                          onClick={() => setChartChannel('water')}
                          className={`px-2.5 py-1 rounded font-medium ${chartChannel === 'water' ? 'bg-[#14213D] text-[#F4EDE0]' : 'text-[#14213D]/78'}`}
                        >
                          Water (L)
                        </button>
                      </div>
                    </div>
                    <div className="p-4 h-72">
                      <ResponsiveContainer width="100%" height="100%">
                        <LineChart data={result.hourlyComparison} margin={{ top: 8, right: 16, left: 6, bottom: 4 }}>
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
                          <Line
                            type="monotone"
                            dataKey={chartChannel === 'electricity' ? 'baselineElectricityKwh' : 'baselineWaterLitres'}
                            name="Baseline (stored mean)"
                            stroke="rgba(20, 33, 61, 0.52)"
                            strokeWidth={1.8}
                            strokeDasharray="4 4"
                            dot={false}
                            isAnimationActive={false}
                          />
                          <Line
                            type="monotone"
                            dataKey={chartChannel === 'electricity' ? 'proposedElectricityKwh' : 'proposedWaterLitres'}
                            name="Proposed scenario (estimated)"
                            stroke="#FF6B5B"
                            strokeWidth={2.2}
                            dot={false}
                            isAnimationActive={false}
                          />
                        </LineChart>
                      </ResponsiveContainer>
                    </div>
                  </div>

                  <div className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md p-5 text-xs space-y-2">
                    <p className="font-semibold text-[#14213D]">● {result.essentialServiceCheck}</p>
                    <ul className="list-disc pl-4 space-y-1 text-[#14213D]/78 leading-relaxed">
                      {result.tradeOffNotes.map((n, i) => (
                        <li key={i}>{n}</li>
                      ))}
                    </ul>
                  </div>
                </>
              )}
            </div>
          </div>

          {/* Saved Scenarios Table */}
          <section className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md overflow-hidden">
            <div className="px-5 py-3 border-b border-[#14213D]/14">
              <h2 className="text-sm font-semibold text-[#14213D]">Saved Scenario Comparisons (SQLite)</h2>
            </div>
            {saved.length === 0 ? (
              <p className="p-5 text-xs text-[#14213D]/65">No scenario snapshots saved yet. Click Save Scenario Snapshot above to archive and compare alternatives.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs border-collapse font-mono tabular-nums">
                  <thead className="bg-[#14213D]/[0.04] border-b border-[#14213D]/22 text-[#14213D]/78 font-sans">
                    <tr>
                      <th className="py-2.5 px-3 text-left font-medium">Scenario</th>
                      <th className="py-2.5 px-3 text-left font-medium">Scope</th>
                      <th className="py-2.5 px-3 text-right font-medium">Horizon</th>
                      <th className="py-2.5 px-3 text-right font-medium">Est. kWh Saved</th>
                      <th className="py-2.5 px-3 text-right font-medium">Est. L Saved</th>
                      <th className="py-2.5 px-3 text-right font-medium">Est. Cost Saved</th>
                      <th className="py-2.5 px-3 text-left font-medium">Saved (UTC)</th>
                      <th className="py-2.5 px-3 text-right font-medium">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#14213D]/12">
                    {saved.map((s) => (
                      <tr key={s.id}>
                        <td className="py-2.5 px-3 font-sans font-medium text-[#14213D]">{s.name}</td>
                        <td className="py-2.5 px-3 font-sans capitalize">{s.zoneId}</td>
                        <td className="py-2.5 px-3 text-right">{s.horizonDays}d</td>
                        <td className="py-2.5 px-3 text-right text-[#14213D]">{formatNum(s.savedElectricityKwh, 1)}</td>
                        <td className="py-2.5 px-3 text-right text-[#14213D]">{formatNum(s.savedWaterLitres, 0)}</td>
                        <td className="py-2.5 px-3 text-right text-[#14213D]">${formatNum(s.estimatedCostSavings, 2)}</td>
                        <td className="py-2.5 px-3 text-[#14213D]/65">{formatShortUtc(s.createdAt)}</td>
                        <td className="py-2.5 px-3 text-right font-sans">
                          <button type="button" onClick={() => loadSaved(s)} className="text-[#14213D] underline decoration-[#FF6B5B] decoration-2 underline-offset-2 hover:decoration-[#14213D]">
                            Load
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      ) : (
        /* Resource Redistribution Intelligence */
        <div className="space-y-5">
          {redistribution && (
            <>
              <div className="grid grid-cols-2 lg:grid-cols-4 bg-[#F4EDE0] border border-[#14213D]/22 rounded-md divide-y lg:divide-y-0 divide-x divide-[#14213D]/14">
                <div className="px-5 py-4">
                  <p className="text-xs text-[#14213D]/65">Idle Zone-Hours Reducible / Day</p>
                  <p className="mt-1 text-2xl font-mono font-semibold tabular-nums text-[#14213D]">
                    {redistribution.totalDailyHoursSaved}
                    <span className="text-xs font-normal text-[#14213D]/65 ml-1.5">hours</span>
                  </p>
                </div>
                <div className="px-5 py-4">
                  <p className="text-xs text-[#14213D]/65">Est. Weekday Electricity Saved</p>
                  <p className="mt-1 text-2xl font-mono font-semibold tabular-nums text-[#14213D]">
                    {formatNum(redistribution.totalDailyKwhSaved, 1)}
                    <span className="text-xs font-normal text-[#14213D]/65 ml-1.5">kWh/day</span>
                  </p>
                </div>
                <div className="px-5 py-4">
                  <p className="text-xs text-[#14213D]/65">Est. Weekday Water Saved</p>
                  <p className="mt-1 text-2xl font-mono font-semibold tabular-nums text-[#14213D]">
                    {formatNum(redistribution.totalDailyLitresSaved, 0)}
                    <span className="text-xs font-normal text-[#14213D]/65 ml-1.5">L/day</span>
                  </p>
                </div>
                <div className="px-5 py-4">
                  <p className="text-xs text-[#14213D]/65">Est. Monthly Impact (22 weekdays)</p>
                  <p className="mt-1 text-2xl font-mono font-semibold tabular-nums text-[#14213D]">
                    ${formatNum(redistribution.totalMonthlyCostSaved, 2)}
                  </p>
                </div>
              </div>

              <div className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md p-5 space-y-4">
                <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
                  <div>
                    <h2 className="text-sm font-semibold text-[#14213D]">24-Hour Schedule Consolidation Matrix</h2>
                    <p className="text-[#14213D]/65">Hours averaging below 28% capacity are marked for HVAC/lighting setback without cutting essential washroom access.</p>
                  </div>
                  <div className="flex items-center gap-4 text-[11px] text-[#14213D]/78">
                    <span className="inline-flex items-center gap-1.5"><span className="w-3 h-3 bg-[#14213D] inline-block" /> Keep full service</span>
                    <span className="inline-flex items-center gap-1.5"><span className="w-3 h-3 bg-[#FF6B5B] inline-block" /> Low utilization (&lt;28% setback)</span>
                    <span className="inline-flex items-center gap-1.5"><span className="w-3 h-3 bg-[#14213D]/[0.08] border border-[#14213D]/22 inline-block" /> Closed / standby</span>
                  </div>
                </div>

                <div className="divide-y divide-[#14213D]/12 overflow-x-auto">
                  {redistribution.zones.map((z) => (
                    <div key={z.zoneId} className="py-4 space-y-2 min-w-[660px]">
                      <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
                        <span className="font-semibold text-[#14213D]">
                          {z.zoneName} · <span className="font-mono font-normal text-[#14213D]/78">Avg utilization {z.avgUtilizationPct}%</span>
                        </span>
                        <span className="font-mono tabular-nums text-[#14213D]">
                          −{z.hoursTrimmedPerDay}h/day · −{formatNum(z.estimatedDailyKwhSaved, 1)} kWh/day · −{formatNum(z.estimatedDailyLitresSaved, 0)} L/day
                        </span>
                      </div>
                      <div className="grid grid-cols-24 gap-0.5">
                        {Array.from({ length: 24 }, (_, h) => {
                          const isLow = z.lowUtilizationHours.includes(h);
                          const isRec = z.recommendedActiveHours.includes(h);
                          const bg = isRec ? 'bg-[#14213D] text-[#F4EDE0]' : isLow ? 'bg-[#FF6B5B] text-[#14213D]' : 'bg-[#14213D]/[0.08] text-[#14213D]/55';
                          return (
                            <div
                              key={h}
                              title={`${z.zoneName} ${String(h).padStart(2, '0')}:00 — ${isRec ? 'Active operating hour' : isLow ? 'Low utilization — candidate for setback' : 'Closed / base standby'}`}
                              className={`h-7 flex items-center justify-center font-mono text-[9.5px] ${bg}`}
                            >
                              {String(h).padStart(2, '0')}
                            </div>
                          );
                        })}
                      </div>
                      <p className="text-xs text-[#14213D]/78">
                        {z.rationale} <span className="text-[#14213D]/65">({z.protectedServiceNote})</span>
                      </p>
                    </div>
                  ))}
                </div>
                <p className="text-[11px] text-[#14213D]/65 pt-2 border-t border-[#14213D]/14">{redistribution.disclaimer}</p>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
