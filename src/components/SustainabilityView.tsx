import { useEffect, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { CampusStateSnapshot, ConservationAnalyticsSummary, SustainabilityResponse } from '../../shared/types.ts';
import { api } from '../lib/api.ts';
import { formatNum } from '../lib/format.ts';

interface SustainabilityViewProps {
  snapshot: CampusStateSnapshot;
}

export function SustainabilityView({ snapshot }: SustainabilityViewProps) {
  const [data, setData] = useState<SustainabilityResponse | null>(null);
  const [conservation, setConservation] = useState<ConservationAnalyticsSummary | null>(null);

  useEffect(() => {
    api.getSustainability().then(setData).catch(() => {});
    api.getConservationAnalytics('all').then(setConservation).catch(() => {});
  }, [snapshot.totalReadings, snapshot.activeAnomaliesCount, snapshot.activeLeakagesCount]);

  if (!data) {
    return <div className="p-6 text-xs text-[#14213D]/65">Computing transparent Green Zone Scores and SDG alignment...</div>;
  }

  const competitionSorted = [...data.zoneScores].sort((a, b) => a.improvementRank - b.improvementRank);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-baseline justify-between gap-4 bg-[#14213D] text-[#F4EDE0] rounded-md px-5 py-4 border border-[#14213D]">
        <div>
          <h1 className="text-2xl font-semibold text-[#F4EDE0]">Sustainability Intelligence</h1>
          <p className="mt-1 text-sm text-[#F4EDE0]/82">
            Transparent Green Zone scoring with essential-service floor protection, fair improvement-based zone competition, and analytical mapping to UN SDGs 6, 7, 11, and 12.
          </p>
        </div>
        <div className="text-right">
          <p className="text-xs text-[#F4EDE0]/70">Campus Mean Score (Internal Rubric)</p>
          <p className="text-2xl font-mono font-semibold tabular-nums text-[#FF6B5B]">
            {formatNum(data.campusMeanScore, 1)}
            <span className="text-xs font-normal text-[#F4EDE0]/70 ml-1">/ 100</span>
          </p>
        </div>
      </div>

      {/* Explicit non-certification notice */}
      <p className="text-xs text-[#14213D]/78 bg-[#14213D]/[0.08] border border-[#14213D]/22 rounded-md px-4 py-2.5 leading-relaxed">
        {data.disclaimer}
      </p>

      {/* Stacked Sub-Score Chart & Transparent Rubric */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-stretch">
        <div className="xl:col-span-7 bg-[#F4EDE0] border border-[#14213D]/22 rounded-md">
          <div className="px-5 py-3.5 border-b border-[#14213D]/14">
            <h2 className="text-sm font-semibold text-[#14213D]">Green Zone Score Decomposition (0–100)</h2>
            <p className="text-xs text-[#14213D]/65">
              Efficiency (/30) + Off-Hours Restraint (/30) + Anomaly Control (/20) + Essential-Service Adequacy Guard (/20)
            </p>
          </div>
          <div className="p-4 h-72">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data.zoneScores} margin={{ top: 10, right: 16, left: 0, bottom: 4 }}>
                <CartesianGrid stroke="rgba(20, 33, 61, 0.14)" strokeDasharray="2 2" vertical={false} />
                <XAxis dataKey="zoneName" tick={{ fontSize: 11, fill: '#14213D' }} stroke="rgba(20, 33, 61, 0.30)" />
                <YAxis domain={[0, 100]} tick={{ fontSize: 10.5, fill: 'rgba(20, 33, 61, 0.68)', fontFamily: 'IBM Plex Mono' }} stroke="rgba(20, 33, 61, 0.30)" width={36} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#F4EDE0',
                    borderColor: '#14213D',
                    borderRadius: '4px',
                    fontSize: '12px',
                    fontFamily: 'IBM Plex Mono, monospace',
                  }}
                />
                <Legend wrapperStyle={{ fontSize: '11px' }} />
                <Bar dataKey="efficiencySubScore" stackId="a" name="Efficiency (/30)" fill="#14213D" isAnimationActive={false} />
                <Bar dataKey="offHoursRestraintSubScore" stackId="a" name="Off-Hours Restraint (/30)" fill="rgba(20, 33, 61, 0.65)" isAnimationActive={false} />
                <Bar dataKey="anomalyControlSubScore" stackId="a" name="Anomaly Control (/20)" fill="#FF6B5B" isAnimationActive={false} />
                <Bar dataKey="essentialServiceSubScore" stackId="a" name="Service Adequacy (/20)" fill="rgba(255, 107, 91, 0.45)" isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Fair Campus Sustainability Competition */}
        <section className="xl:col-span-5 bg-[#F4EDE0] border border-[#14213D]/22 rounded-md flex flex-col">
          <div className="px-5 py-3.5 border-b border-[#14213D]/14">
            <h2 className="text-sm font-semibold text-[#14213D]">Campus Sustainability Competition</h2>
            <p className="text-xs text-[#14213D]/65">
              Ranked by off-hours waste change vs each zone&apos;s own earlier baseline. Zones failing minimum occupied hygiene/ventilation floors cannot place above compliant zones.
            </p>
          </div>
          <ol className="divide-y divide-[#14213D]/12 flex-1">
            {competitionSorted.map((z) => (
              <li key={z.zoneId} className="px-5 py-3.5 text-xs flex items-start justify-between gap-3">
                <div>
                  <p className="font-semibold text-[#14213D]">
                    <span className="font-mono text-[#14213D]/65 mr-2">0{z.improvementRank}.</span>
                    {z.zoneName}
                  </p>
                  <p className="mt-0.5 text-[#14213D]/78">
                    {z.essentialServiceCompliant ? (
                      <span className="text-[#14213D]">● Service floor compliant</span>
                    ) : (
                      <span className="text-[#14213D]">✖ Below essential floor (capped)</span>
                    )}
                    <span className="mx-1.5 text-[#14213D]/55">·</span>
                    <span className="font-mono tabular-nums">Score {formatNum(z.totalScore, 1)}/100</span>
                  </p>
                </div>
                <div className="text-right font-mono tabular-nums shrink-0">
                  <p className={z.recentWasteChangePct <= 0 ? 'text-[#14213D] font-semibold' : 'text-[#14213D] font-semibold'}>
                    {z.recentWasteChangePct > 0 ? `+${formatNum(z.recentWasteChangePct, 1)}%` : `${formatNum(z.recentWasteChangePct, 1)}%`}
                  </p>
                  <p className="text-[10.5px] text-[#14213D]/65 font-sans">off-hrs waste Δ</p>
                </div>
              </li>
            ))}
          </ol>
        </section>
      </div>

      {/* UN SDG Alignment Table (SDGs 6, 7, 11, 12) */}
      <section className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#14213D]/14">
          <h2 className="text-sm font-semibold text-[#14213D]">UN Sustainable Development Goals Alignment</h2>
          <p className="text-xs text-[#14213D]/65">Live metric mapping from SQLite records to SDG 6, SDG 7, SDG 11, and SDG 12 (non-certified analytical estimates).</p>
        </div>
        <div className="divide-y divide-[#14213D]/14">
          {data.sdgs.map((sdg) => (
            <div key={sdg.goalNumber} className="p-5 grid grid-cols-1 lg:grid-cols-12 gap-4 text-xs">
              <div className="lg:col-span-3">
                <p className="font-mono font-semibold text-[#14213D]">SDG {sdg.goalNumber}</p>
                <h3 className="mt-0.5 text-sm font-semibold text-[#14213D]">{sdg.title}</h3>
                <p className="mt-2 text-[#14213D]/65">{sdg.metricLabel}</p>
                <p className="mt-0.5 font-mono font-semibold tabular-nums text-[#14213D]">{sdg.metricValue}</p>
                <p className="mt-0.5 text-[11px] font-mono text-[#14213D]/65">{sdg.metricSource}</p>
              </div>
              <div className="lg:col-span-3 space-y-1">
                <p className="font-medium text-[#14213D]/78">Detected issue</p>
                <p className="text-[#14213D] leading-relaxed">{sdg.detectedProblem}</p>
              </div>
              <div className="lg:col-span-3 space-y-1">
                <p className="font-medium text-[#14213D]/78">Recommended action</p>
                <p className="text-[#14213D] leading-relaxed">{sdg.recommendedAction}</p>
              </div>
              <div className="lg:col-span-3 space-y-1">
                <p className="font-medium text-[#14213D]/78">Estimated improvement</p>
                <p className="text-[#14213D] leading-relaxed font-medium">{sdg.estimatedImprovement}</p>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Transparent Formula Audit & Prioritized Recommendations */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        <section className="xl:col-span-6 bg-[#F4EDE0] border border-[#14213D]/22 rounded-md overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[#14213D]/14">
            <h2 className="text-sm font-semibold text-[#14213D]">Formula &amp; Service-Floor Audit</h2>
          </div>
          <div className="divide-y divide-[#14213D]/12 text-xs">
            {data.zoneScores.map((z) => (
              <div key={z.zoneId} className="px-5 py-3.5 space-y-1">
                <div className="flex justify-between">
                  <span className="font-semibold text-[#14213D]">{z.zoneCode} · {z.zoneName}</span>
                  <span className="font-mono tabular-nums font-semibold text-[#14213D]">{formatNum(z.totalScore, 1)} / 100</span>
                </div>
                <p className="font-mono text-[11px] text-[#14213D]/78">{z.formulaSummary}</p>
                <p className="text-[#14213D]/65">{z.essentialServiceNote}</p>
              </div>
            ))}
          </div>
        </section>

        <section className="xl:col-span-6 bg-[#F4EDE0] border border-[#14213D]/22 rounded-md overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[#14213D]/14">
            <h2 className="text-sm font-semibold text-[#14213D]">Prioritized Sustainability Recommendations</h2>
          </div>
          <div className="divide-y divide-[#14213D]/12 text-xs">
            {data.recommendations.map((rec) => (
              <div key={rec.id} className="px-5 py-3.5 space-y-1">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="font-semibold text-[#14213D]">{rec.title}</span>
                  <span
                    className={`font-mono text-[11px] shrink-0 ${
                      rec.priority === 'high' ? 'text-[#14213D]' : rec.priority === 'medium' ? 'text-[#14213D]' : 'text-[#14213D]'
                    }`}
                  >
                    {rec.priority === 'high' ? '✖ High' : rec.priority === 'medium' ? '▲ Medium' : '● Low'}
                  </span>
                </div>
                <p className="text-[#14213D]/78">Evidence: {rec.evidence}</p>
                <p className="text-[#14213D]">Action: {rec.action}</p>
                <p className="font-mono text-[11px] text-[#14213D]">{rec.estimatedImpact}</p>
              </div>
            ))}
          </div>
        </section>
      </div>

      {conservation && (
        <section className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md p-5 space-y-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-sm font-semibold text-[#14213D]">
              Intelligent Resource Control — Confirmed Conservation Impact (SIMULATED)
            </h2>
            <span className="font-mono text-[11px] text-[#14213D]/72">
              {conservation.autoShutdownCount} auto-shutdown(s) · {conservation.possibleLeakageCount} leak valve closure(s)
            </span>
          </div>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
            <div className="bg-[#14213D]/[0.04] border border-[#14213D]/14 rounded p-3">
              <p className="text-[#14213D]/68">Electricity Saved (ESTIMATED)</p>
              <p className="font-mono font-semibold text-sm tabular-nums text-[#14213D] mt-0.5">
                {formatNum(conservation.estimatedElectricitySavedKwh, 2)} kWh
              </p>
            </div>
            <div className="bg-[#14213D]/[0.04] border border-[#14213D]/14 rounded p-3">
              <p className="text-[#14213D]/68">Electricity Saved (MEASURED)</p>
              <p className="font-mono font-semibold text-sm tabular-nums text-[#FF6B5B] mt-0.5">
                {formatNum(conservation.measuredElectricitySavedKwh, 2)} kWh
              </p>
            </div>
            <div className="bg-[#14213D]/[0.04] border border-[#14213D]/14 rounded p-3">
              <p className="text-[#14213D]/68">Water Saved (ESTIMATED)</p>
              <p className="font-mono font-semibold text-sm tabular-nums text-[#14213D] mt-0.5">
                {formatNum(conservation.estimatedWaterSavedLitres, 1)} L
              </p>
            </div>
            <div className="bg-[#14213D]/[0.04] border border-[#14213D]/14 rounded p-3">
              <p className="text-[#14213D]/68">Water Saved (MEASURED)</p>
              <p className="font-mono font-semibold text-sm tabular-nums text-[#FF6B5B] mt-0.5">
                {formatNum(conservation.measuredWaterSavedLitres, 1)} L
              </p>
            </div>
          </div>
          <p className="text-[11px] text-[#14213D]/65">{conservation.methodologyNote}</p>
        </section>
      )}
    </div>
  );
}
