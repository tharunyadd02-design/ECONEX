import type {
  AnomalyEvent,
  CampusZoneMeta,
  LeakageInvestigation,
  SensorConfig,
  SensorReading,
  ZoneId,
} from '../../shared/types.ts';
import { formatNum, formatSourceTag } from '../lib/format.ts';
import type { WokwiAlertItem, WokwiZoneSnapshot } from '../lib/wokwiTelemetry.ts';

export type BlueprintLayer = 'all' | 'electricity' | 'water' | 'anomalies';

interface CampusBlueprintProps {
  zones: CampusZoneMeta[];
  sensors: SensorConfig[];
  latestByZone: Record<ZoneId, SensorReading | null>;
  recentAnomalies: AnomalyEvent[];
  activeLeakages: LeakageInvestigation[];
  selectedZone: ZoneId;
  layer: BlueprintLayer;
  onSelectZone: (zoneId: ZoneId) => void;
  dataSourceMode?: 'sqlite' | 'supabase';
  supabaseZones?: Record<ZoneId, WokwiZoneSnapshot | null> | null;
  supabaseAlerts?: WokwiAlertItem[];
  supabaseLatestAt?: string | null;
}

interface ZoneRect {
  zoneId: ZoneId;
  x: number;
  y: number;
  w: number;
  h: number;
}

const ZONE_RECTS: ZoneRect[] = [
  { zoneId: 'classroom', x: 34, y: 52, w: 238, h: 162 },
  { zoneId: 'lab', x: 34, y: 242, w: 238, h: 162 },
  { zoneId: 'washroom', x: 340, y: 144, w: 204, h: 168 },
  { zoneId: 'seminar', x: 612, y: 52, w: 254, h: 162 },
  { zoneId: 'canteen', x: 612, y: 242, w: 254, h: 162 },
];

export function CampusBlueprint({
  zones,
  sensors,
  latestByZone,
  recentAnomalies,
  activeLeakages,
  selectedZone,
  layer,
  onSelectZone,
  dataSourceMode = 'sqlite',
  supabaseZones = null,
  supabaseAlerts = [],
  supabaseLatestAt = null,
}: CampusBlueprintProps) {
  const isSupabase = dataSourceMode === 'supabase';
  const zoneById = new Map(zones.map((z) => [z.zoneId, z]));
  const sensorById = new Map(sensors.map((s) => [s.zoneId, s]));
  const sharedLeakActive = !isSupabase && activeLeakages.some((l) => l.scope === 'shared_pipeline' && l.status !== 'resolved');

  const zoneState = (zoneId: ZoneId) => {
    if (isSupabase) {
      const supa = supabaseZones?.[zoneId] ?? null;
      const zoneAlerts = supabaseAlerts.filter((a) => a.appZoneId === zoneId);
      if (zoneAlerts.some((a) => a.severity === 'critical')) {
        return { tone: 'critical' as const, label: '✖ Critical alert' };
      }
      if (zoneAlerts.some((a) => a.severity === 'high' || a.severity === 'medium')) {
        return { tone: 'warning' as const, label: '▲ Simulated alert' };
      }
      if (supa?.hasData) {
        return { tone: 'nominal' as const, label: '● Connected' };
      }
      return { tone: 'paused' as const, label: '◫ No data' };
    }

    const latest = latestByZone[zoneId];
    const sensor = sensorById.get(zoneId);
    const hasActiveLeak = activeLeakages.some(
      (l) => l.status !== 'resolved' && l.affectedZones.includes(zoneId),
    );
    const latestAnom = latest
      ? recentAnomalies.find(
          (a) => a.zoneId === zoneId && a.timestamp === latest.timestamp && a.disposition !== 'dismissed_expected',
        )
      : undefined;
    const hasFault = sensor && sensor.activeFault !== 'none';

    if (hasActiveLeak) return { tone: 'critical' as const, label: '✖ Possible leak' };
    if (latestAnom?.severity === 'critical') return { tone: 'critical' as const, label: '✖ Critical anomaly' };
    if (latestAnom || hasFault) return { tone: 'warning' as const, label: '▲ Elevated anomaly' };
    if (sensor?.status === 'paused') return { tone: 'paused' as const, label: '◫ Sensor paused' };
    return { tone: 'nominal' as const, label: '● Nominal' };
  };

  const showElec = layer === 'all' || layer === 'electricity';
  const showWater = layer === 'all' || layer === 'water';
  const showAnom = layer === 'all' || layer === 'anomalies';

  const latestClock = isSupabase
    ? supabaseLatestAt ?? ''
    : latestByZone.classroom?.timestamp ?? latestByZone.washroom?.timestamp ?? '';

  return (
    <div className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b border-[#F4EDE0]/15 bg-[#14213D] text-xs text-[#F4EDE0]/80">
        <div className="flex items-center gap-2">
          <span className="font-medium text-[#F4EDE0]">Campus Utility Schematic</span>
          <span aria-hidden="true">·</span>
          <span>5 Monitored Zones</span>
          <span aria-hidden="true">·</span>
          <span className="font-mono text-[#FF6B5B]">
            {isSupabase ? 'SUPABASE · WOKWI SIMULATED' : 'LOCAL SQLITE · SIMULATED'}
          </span>
        </div>
        <div className="font-mono tabular-nums text-[11px] text-[#F4EDE0]/70">
          {latestClock ? `Snapshot ${latestClock.slice(0, 10)} ${latestClock.slice(11, 16)} UTC` : 'No readings yet'}
        </div>
      </div>

      <div className="p-3 bg-[#14213D]/[0.04]">
        <svg
          viewBox="0 0 900 456"
          className="w-full h-auto block cursor-crosshair select-none"
          role="img"
          aria-label="Interactive five-zone campus architectural and utility schematic"
        >
          <defs>
            <pattern id="lab-grid" width="24" height="24" patternUnits="userSpaceOnUse">
              <path d="M 24 0 L 0 0 0 24" fill="none" stroke="rgba(20, 33, 61, 0.1)" strokeWidth="0.8" />
            </pattern>
          </defs>

          <rect x="0" y="0" width="900" height="456" fill="#F4EDE0" />
          <rect x="0" y="0" width="900" height="456" fill="url(#lab-grid)" />

          {/* Wing labels */}
          <text x="34" y="34" fill="rgba(20, 33, 61, 0.68)" fontSize="11" fontWeight="500" fontFamily="IBM Plex Mono, monospace">
            WEST ACADEMIC WING
          </text>
          <text x="340" y="34" fill="rgba(20, 33, 61, 0.68)" fontSize="11" fontWeight="500" fontFamily="IBM Plex Mono, monospace">
            CENTRAL UTILITY CORE
          </text>
          <text x="612" y="34" fill="rgba(20, 33, 61, 0.68)" fontSize="11" fontWeight="500" fontFamily="IBM Plex Mono, monospace">
            EAST COMMON WING
          </text>

          {/* Main Electrical Bus & Feeders */}
          {showElec && (
            <g aria-label="Electrical feeders">
              <rect x="386" y="48" width="112" height="28" rx="3" fill="#14213D" stroke="#14213D" strokeWidth="1" />
              <text x="442" y="66" textAnchor="middle" fill="#F4EDE0" fontSize="10" fontWeight="600" fontFamily="IBM Plex Mono, monospace">
                MAIN BUS E-0
              </text>
              {/* Feeder spine */}
              <path d="M 386 62 L 306 62 L 306 318 L 272 318" fill="none" stroke="#14213D" strokeWidth="1.6" strokeDasharray="5 3" />
              <path d="M 306 118 L 272 118" fill="none" stroke="#14213D" strokeWidth="1.6" strokeDasharray="5 3" />
              <path d="M 442 76 L 442 144" fill="none" stroke="#14213D" strokeWidth="1.6" strokeDasharray="5 3" />
              <path d="M 498 62 L 578 62 L 578 318 L 612 318" fill="none" stroke="#14213D" strokeWidth="1.6" strokeDasharray="5 3" />
              <path d="M 578 118 L 612 118" fill="none" stroke="#14213D" strokeWidth="1.6" strokeDasharray="5 3" />
              <text x="278" y="112" fill="#14213D" fontSize="8.5" fontFamily="IBM Plex Mono, monospace">E1</text>
              <text x="278" y="312" fill="#14213D" fontSize="8.5" fontFamily="IBM Plex Mono, monospace">E2</text>
              <text x="447" y="114" fill="#14213D" fontSize="8.5" fontFamily="IBM Plex Mono, monospace">E3</text>
              <text x="588" y="112" fill="#14213D" fontSize="8.5" fontFamily="IBM Plex Mono, monospace">E4</text>
              <text x="588" y="312" fill="#14213D" fontSize="8.5" fontFamily="IBM Plex Mono, monospace">E5</text>
            </g>
          )}

          {/* Water Supply Headers & Shared Trunk MAIN-W2 */}
          {showWater && (
            <g aria-label="Water distribution mains">
              <rect x="378" y="388" width="128" height="28" rx="3" fill="rgba(20, 33, 61, 0.1)" stroke="#14213D" strokeWidth="1" />
              <text x="442" y="406" textAnchor="middle" fill="#14213D" fontSize="10" fontWeight="600" fontFamily="IBM Plex Mono, monospace">
                WATER HEADER W-0
              </text>
              {/* West independent branches W1A & W1B */}
              <path d="M 378 402 L 292 402 L 292 152 L 272 152" fill="none" stroke="rgba(20, 33, 61, 0.58)" strokeWidth="1.8" />
              <path d="M 292 346 L 272 346" fill="none" stroke="rgba(20, 33, 61, 0.58)" strokeWidth="1.8" />
              <text x="297" y="198" fill="rgba(20, 33, 61, 0.78)" fontSize="8.5" fontFamily="IBM Plex Mono, monospace">W1A</text>
              <text x="297" y="378" fill="rgba(20, 33, 61, 0.78)" fontSize="8.5" fontFamily="IBM Plex Mono, monospace">W1B</text>

              {/* East independent Seminar branch W3 */}
              <path d="M 506 402 L 594 402 L 594 152 L 612 152" fill="none" stroke="rgba(20, 33, 61, 0.58)" strokeWidth="1.8" />
              <text x="567" y="198" fill="rgba(20, 33, 61, 0.78)" fontSize="8.5" fontFamily="IBM Plex Mono, monospace">W3</text>

              {/* Shared trunk MAIN-W2 coupling Washroom (Z-03) and Canteen (Z-05) */}
              <path
                d="M 442 388 L 442 348 L 442 312 M 442 348 L 612 348"
                fill="none"
                stroke={sharedLeakActive ? '#FF6B5B' : 'rgba(20, 33, 61, 0.72)'}
                strokeWidth={sharedLeakActive ? '3.6' : '2.8'}
              />
              <circle cx="442" cy="348" r="4.5" fill={sharedLeakActive ? '#FF6B5B' : '#14213D'} />
              <text
                x="526"
                y="341"
                textAnchor="middle"
                fill="#14213D"
                fontSize="8.8"
                fontWeight="600"
                fontFamily="IBM Plex Mono, monospace"
              >
                {sharedLeakActive ? '✖ MAIN-W2 SHARED ALERT' : 'MAIN-W2 SHARED TRUNK'}
              </text>
            </g>
          )}

          {/* Five interactive zone blocks */}
          {ZONE_RECTS.map((rect) => {
            const meta = zoneById.get(rect.zoneId);
            const sensor = sensorById.get(rect.zoneId);
            const latest = latestByZone[rect.zoneId];
            const supa = isSupabase ? (supabaseZones?.[rect.zoneId] ?? null) : null;
            if (!meta) return null;

            const isSelected = selectedZone === rect.zoneId;
            const st = zoneState(rect.zoneId);

            const strokeColor =
              showAnom && (st.tone === 'critical' || st.tone === 'warning')
                ? '#FF6B5B'
                : isSelected
                  ? '#FF6B5B'
                  : 'rgba(20, 33, 61, 0.28)';

            const fillTint =
              showAnom && st.tone === 'critical'
                ? 'rgba(255, 107, 91, 0.16)'
                : showAnom && st.tone === 'warning'
                  ? 'rgba(255, 107, 91, 0.08)'
                  : '#F4EDE0';

            const statusColor =
              st.tone === 'critical' || st.tone === 'warning'
                ? '#14213D'
                : st.tone === 'paused'
                  ? 'rgba(20, 33, 61, 0.6)'
                  : '#14213D';

            const elecText = isSupabase
              ? supa?.electricityUsage
                ? formatNum(supa.electricityUsage.value, 2)
                : '—'
              : latest
                ? formatNum(latest.electricityKwh, 2)
                : '—';
            const elecUnit = isSupabase ? supa?.electricityUsage?.unit ?? 'kWh' : 'kWh';

            const waterText = isSupabase
              ? supa?.waterFlow
                ? formatNum(supa.waterFlow.value, 1)
                : '—'
              : latest
                ? formatNum(latest.waterLitres, 1)
                : '—';
            const waterUnit = isSupabase ? supa?.waterFlow?.unit ?? 'L/min' : 'L';

            const showOccupancyBar = !isSupabase || (supa?.occupancy !== null && supa?.occupancy !== undefined);
            const activeOcc = isSupabase ? (supa?.occupancy ?? 0) : (latest?.occupancy ?? 0);
            const occPct = showOccupancyBar && (isSupabase ? supa?.hasData : Boolean(latest))
              ? Math.min(1, activeOcc / Math.max(1, meta.maxCapacity))
              : 0;
            const barWidth = rect.w - 32;

            const envSummary = isSupabase
              ? [
                  supa?.temperature ? `${formatNum(supa.temperature.value, 1)}${supa.temperature.unit}` : '—°C',
                  supa?.humidity ? `${formatNum(supa.humidity.value, 0)}${supa.humidity.unit}` : '—%',
                  supa?.lightLevel ? `${formatNum(supa.lightLevel.value, 0)} ${supa.lightLevel.unit}` : '— lux',
                ].join(' · ')
              : '';

            const displayZoneName = isSupabase && supa?.zoneName ? supa.zoneName : meta.name;

            return (
              <g
                key={rect.zoneId}
                role="button"
                tabIndex={0}
                aria-label={`Inspect ${displayZoneName} (${meta.code})`}
                onClick={() => onSelectZone(rect.zoneId)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelectZone(rect.zoneId);
                  }
                }}
                className="cursor-pointer focus:outline-none"
              >
                {isSelected && (
                  <rect
                    x={rect.x - 4}
                    y={rect.y - 4}
                    width={rect.w + 8}
                    height={rect.h + 8}
                    rx="7"
                    fill="none"
                    stroke="#FF6B5B"
                    strokeWidth="2"
                    strokeOpacity="0.65"
                  />
                )}
                <rect
                  x={rect.x}
                  y={rect.y}
                  width={rect.w}
                  height={rect.h}
                  rx="4"
                  fill="#F4EDE0"
                />
                <rect
                  x={rect.x}
                  y={rect.y}
                  width={rect.w}
                  height={rect.h}
                  rx="4"
                  fill={fillTint}
                  stroke={strokeColor}
                  strokeWidth={isSelected || (showAnom && st.tone !== 'nominal') ? '2' : '1.1'}
                />

                {/* Code & Sensor ID line */}
                <text
                  x={rect.x + 16}
                  y={rect.y + 22}
                  fill="rgba(20, 33, 61, 0.65)"
                  fontSize="10"
                  fontFamily="IBM Plex Mono, monospace"
                >
                  {isSupabase && supa ? `${meta.code} · Zone #${supa.zoneId}` : `${meta.code} · ${meta.sensorId}`}
                </text>

                {/* Status text with glyph (never color alone) */}
                <text
                  x={rect.x + rect.w - 16}
                  y={rect.y + 22}
                  textAnchor="end"
                  fill={statusColor}
                  fontSize="9.8"
                  fontWeight="600"
                  fontFamily="IBM Plex Sans, sans-serif"
                >
                  {st.label}
                </text>

                {/* Zone Name */}
                <text
                  x={rect.x + 16}
                  y={rect.y + 44}
                  fill="#14213D"
                  fontSize="15"
                  fontWeight="600"
                  fontFamily="IBM Plex Sans, sans-serif"
                >
                  {displayZoneName}
                </text>

                {/* Divider hairline */}
                <line
                  x1={rect.x + 16}
                  y1={rect.y + 55}
                  x2={rect.x + rect.w - 16}
                  y2={rect.y + 55}
                  stroke="rgba(20, 33, 61, 0.14)"
                  strokeWidth="1"
                />

                {/* Dual Channel Readouts */}
                <text
                  x={rect.x + 16}
                  y={rect.y + 73}
                  fill="rgba(20, 33, 61, 0.65)"
                  fontSize="9.5"
                  fontFamily="IBM Plex Sans, sans-serif"
                >
                  Electricity
                </text>
                <text
                  x={rect.x + 16}
                  y={rect.y + 93}
                  fill={layer === 'water' ? 'rgba(20, 33, 61, 0.38)' : '#14213D'}
                  fontSize="17"
                  fontWeight="600"
                  fontFamily="IBM Plex Mono, monospace"
                >
                  {elecText}
                  <tspan fontSize="9.5" fill="rgba(20, 33, 61, 0.65)" dx="3">{elecUnit}</tspan>
                </text>

                <text
                  x={rect.x + rect.w / 2 + 4}
                  y={rect.y + 73}
                  fill="rgba(20, 33, 61, 0.65)"
                  fontSize="9.5"
                  fontFamily="IBM Plex Sans, sans-serif"
                >
                  {isSupabase ? 'Water Flow' : 'Water'}
                </text>
                <text
                  x={rect.x + rect.w / 2 + 4}
                  y={rect.y + 93}
                  fill={layer === 'electricity' ? 'rgba(20, 33, 61, 0.38)' : '#14213D'}
                  fontSize="17"
                  fontWeight="600"
                  fontFamily="IBM Plex Mono, monospace"
                >
                  {waterText}
                  <tspan fontSize="9.5" fill="rgba(20, 33, 61, 0.65)" dx="3">{waterUnit}</tspan>
                </text>

                {/* Occupancy meter (SQLite or Supabase with occupancy) OR ESP32 Temp/Humidity/Light strip */}
                {showOccupancyBar ? (
                  <>
                    <text
                      x={rect.x + 16}
                      y={rect.y + 118}
                      fill="rgba(20, 33, 61, 0.78)"
                      fontSize="10"
                      fontFamily="IBM Plex Sans, sans-serif"
                    >
                      Occupancy
                    </text>
                    <text
                      x={rect.x + rect.w - 16}
                      y={rect.y + 118}
                      textAnchor="end"
                      fill="#14213D"
                      fontSize="10"
                      fontFamily="IBM Plex Mono, monospace"
                    >
                      {isSupabase
                        ? `${activeOcc} / ${meta.maxCapacity}`
                        : latest
                          ? `${latest.occupancy} / ${meta.maxCapacity}`
                          : `— / ${meta.maxCapacity}`}
                    </text>
                    <rect x={rect.x + 16} y={rect.y + 124} width={barWidth} height="5" rx="1.5" fill="rgba(20, 33, 61, 0.14)" />
                    <rect
                      x={rect.x + 16}
                      y={rect.y + 124}
                      width={Math.max(0, barWidth * occPct)}
                      height="5"
                      rx="1.5"
                      fill="#FF6B5B"
                    />
                  </>
                ) : (
                  <>
                    <text
                      x={rect.x + 16}
                      y={rect.y + 116}
                      fill="rgba(20, 33, 61, 0.65)"
                      fontSize="9.5"
                      fontFamily="IBM Plex Sans, sans-serif"
                    >
                      Temp · Humidity · Light
                    </text>
                    <text
                      x={rect.x + 16}
                      y={rect.y + 131}
                      fill={supa?.hasData ? '#14213D' : 'rgba(20, 33, 61, 0.5)'}
                      fontSize="9.6"
                      fontFamily="IBM Plex Mono, monospace"
                    >
                      {envSummary}
                    </text>
                  </>
                )}

                {/* Footer metadata inside block */}
                <text
                  x={rect.x + 16}
                  y={rect.y + rect.h - 12}
                  fill="rgba(20, 33, 61, 0.65)"
                  fontSize="9"
                  fontFamily="IBM Plex Mono, monospace"
                >
                  {isSupabase
                    ? supa?.hasData
                      ? supa.sourceLabel
                      : 'awaiting Supabase row'
                    : latest
                      ? `${latest.operatingStatus} · ${formatSourceTag(latest.dataSource)}`
                      : 'awaiting sample'}
                </text>
                <text
                  x={rect.x + rect.w - 16}
                  y={rect.y + rect.h - 12}
                  textAnchor="end"
                  fill="rgba(20, 33, 61, 0.65)"
                  fontSize="9"
                  fontFamily="IBM Plex Mono, monospace"
                >
                  {isSupabase
                    ? supa?.hasData
                      ? `${supa.readingCount} rows`
                      : '0 rows'
                    : sensor
                      ? `${String(sensor.operatingStartHour).padStart(2, '0')}–${String(sensor.operatingEndHour).padStart(2, '0')}h`
                      : ''}
                </text>
              </g>
            );
          })}

          {/* Subtle legend row at bottom */}
          <g transform="translate(34, 434)" fontFamily="IBM Plex Sans, sans-serif" fontSize="10" fill="#14213D">
            <line x1="0" y1="0" x2="18" y2="0" stroke="#14213D" strokeWidth="1.6" strokeDasharray="5 3" />
            <text x="24" y="3.5">Electrical Feeder</text>

            <line x1="132" y1="0" x2="150" y2="0" stroke="rgba(20, 33, 61, 0.6)" strokeWidth="2.2" />
            <text x="156" y="3.5">Water Branch / Shared Trunk MAIN-W2</text>

            <text x="380" y="3.5" fill="#14213D" fontWeight="600">●</text>
            <text x="392" y="3.5">Nominal</text>

            <text x="456" y="3.5" fill="#FF6B5B" fontWeight="600">▲</text>
            <text x="468" y="3.5">Elevated Anomaly</text>

            <text x="578" y="3.5" fill="#FF6B5B" fontWeight="600">✖</text>
            <text x="590" y="3.5">Critical / Possible Leak</text>
          </g>
        </svg>
      </div>
    </div>
  );
}
