import { useEffect, useState } from 'react';
import { Pause, Play, RotateCcw, Save, StepForward } from 'lucide-react';
import type {
  CampusStateSnapshot,
  DayType,
  ScenarioFaultType,
  SensorConfig,
  ZoneId,
} from '../../shared/types.ts';
import { api } from '../lib/api.ts';
import { formatNum, formatShortUtc } from '../lib/format.ts';

interface SensorControlViewProps {
  snapshot: CampusStateSnapshot;
  onSnapshotUpdate: (snap: CampusStateSnapshot, notice?: string) => void;
}

const FAULT_OPTIONS_BY_ZONE: Record<ZoneId, Array<{ value: ScenarioFaultType; label: string }>> = {
  classroom: [
    { value: 'none', label: 'None (nominal schedule)' },
    { value: 'empty_room_hvac', label: 'Empty-room HVAC / lighting waste' },
    { value: 'equipment_surge', label: 'Equipment power surge' },
    { value: 'slow_drip_leak', label: 'SIMULATED LEAKAGE (dispenser drip)' },
  ],
  lab: [
    { value: 'none', label: 'None (nominal + server baseline)' },
    { value: 'overnight_workstations', label: 'Overnight workstations left on' },
    { value: 'compute_spike', label: 'Unscheduled compute spike' },
    { value: 'slow_drip_leak', label: 'SIMULATED LEAKAGE (cooling drip)' },
  ],
  washroom: [
    { value: 'none', label: 'None (nominal break pulses)' },
    { value: 'night_leak', label: 'SIMULATED LEAKAGE (night/continuous)' },
    { value: 'shared_pipeline_leak', label: 'SIMULATED LEAKAGE (shared trunk MAIN-W2)' },
    { value: 'pipe_burst_leak', label: 'SIMULATED LEAKAGE (high-flow burst)' },
    { value: 'exhaust_left_on', label: 'Exhaust fan left running off-hours' },
  ],
  seminar: [
    { value: 'none', label: 'None (nominal event schedule)' },
    { value: 'empty_room_hvac', label: 'Empty auditorium chiller left on' },
    { value: 'unscheduled_event_load', label: 'Unscheduled hall power load' },
    { value: 'valve_drip_leak', label: 'SIMULATED LEAKAGE (stuck valve drip)' },
    { value: 'pipe_burst_leak', label: 'SIMULATED LEAKAGE (pantry burst)' },
  ],
  canteen: [
    { value: 'none', label: 'None (nominal meal peaks + fridge)' },
    { value: 'continuous_leak', label: 'SIMULATED LEAKAGE (continuous leak)' },
    { value: 'shared_pipeline_leak', label: 'SIMULATED LEAKAGE (shared trunk MAIN-W2)' },
    { value: 'pipe_burst_leak', label: 'SIMULATED LEAKAGE (high-flow burst)' },
    { value: 'kitchen_equipment_left_on', label: 'Kitchen ovens left energized off-hours' },
    { value: 'equipment_surge', label: 'Equipment surge' },
  ],
};

export function SensorControlView({ snapshot, onSnapshotUpdate }: SensorControlViewProps) {
  const [drafts, setDrafts] = useState<Record<ZoneId, SensorConfig>>(() => {
    const map = {} as Record<ZoneId, SensorConfig>;
    for (const s of snapshot.sensors) map[s.zoneId] = { ...s };
    return map;
  });
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [intervalDraft, setIntervalDraft] = useState(snapshot.samplingIntervalMinutes);

  useEffect(() => {
    const map = {} as Record<ZoneId, SensorConfig>;
    for (const s of snapshot.sensors) map[s.zoneId] = { ...s };
    setDrafts(map);
    setIntervalDraft(snapshot.samplingIntervalMinutes);
  }, [snapshot.sensors, snapshot.samplingIntervalMinutes]);

  const updateDraft = (zoneId: ZoneId, patch: Partial<SensorConfig>) => {
    setDrafts((prev) => ({ ...prev, [zoneId]: { ...prev[zoneId], ...patch } }));
  };

  const handleBulk = async (action: 'start_all' | 'pause_all' | 'reset_all' | 'clear_faults') => {
    setBusyKey(action);
    try {
      const res = await api.bulkSensors(action);
      onSnapshotUpdate(res.snapshot, `Applied bulk action: ${action.replace(/_/g, ' ')}.`);
    } finally {
      setBusyKey(null);
    }
  };

  const handleGlobalInterval = async (minutes: number) => {
    setIntervalDraft(minutes);
    const snap = await api.updateSimulationConfig({ samplingIntervalMinutes: minutes });
    onSnapshotUpdate(snap, `Updated sampling interval for all sensors to ${minutes} minutes.`);
  };

  const handleSave = async (zoneId: ZoneId) => {
    setBusyKey(`save_${zoneId}`);
    try {
      const d = drafts[zoneId];
      const res = await api.updateSensor(zoneId, {
        operatingStartHour: d.operatingStartHour,
        operatingEndHour: d.operatingEndHour,
        samplingIntervalMinutes: d.samplingIntervalMinutes,
        dayTypeOverride: d.dayTypeOverride,
        peakOccupancy: d.peakOccupancy,
        baseElectricityKwh: d.baseElectricityKwh,
        baseWaterLitres: d.baseWaterLitres,
        activeFault: d.activeFault,
        seed: d.seed,
      });
      onSnapshotUpdate(res.snapshot, `Saved configuration for ${res.sensor.sensorId} (${res.sensor.zoneName}).`);
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggle = async (cfg: SensorConfig) => {
    setBusyKey(`toggle_${cfg.zoneId}`);
    try {
      const next = cfg.status === 'running' ? 'paused' : 'running';
      const res = await api.updateSensor(cfg.zoneId, { status: next });
      onSnapshotUpdate(res.snapshot, `${cfg.sensorId} is now ${next}.`);
    } finally {
      setBusyKey(null);
    }
  };

  const handleReset = async (zoneId: ZoneId) => {
    setBusyKey(`reset_${zoneId}`);
    try {
      const res = await api.resetSensor(zoneId);
      onSnapshotUpdate(res.snapshot, `Reset ${res.sensor.sensorId} to default parameters.`);
    } finally {
      setBusyKey(null);
    }
  };

  const handleEmit = async (zoneId: ZoneId) => {
    setBusyKey(`emit_${zoneId}`);
    try {
      const res = await api.emitSingleSensor(zoneId);
      onSnapshotUpdate(res.snapshot, `Emitted one SIMULATED sample for ${zoneId}.`);
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4 bg-[#14213D] text-[#F4EDE0] rounded-md px-5 py-4 border border-[#14213D]">
        <div>
          <h1 className="text-2xl font-semibold text-[#F4EDE0]">Sensor Control Centre</h1>
          <p className="mt-1 text-sm text-[#F4EDE0]/82">
            Start, pause, reset, trigger, and configure each of the five independent virtual sensor modules. Every generated record carries <span className="font-mono text-xs text-[#FF6B5B]">data_source = simulation</span> and is never presented as a physical measurement.
          </p>
        </div>
      </div>

      {/* Bulk Master Controls */}
      <div className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md px-4 py-3 flex flex-wrap items-center gap-2 text-xs">
        <button
          type="button"
          disabled={busyKey !== null}
          onClick={() => handleBulk('start_all')}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 font-semibold text-[#14213D] bg-[#FF6B5B] rounded hover:bg-[#FF6B5B]/85 whitespace-nowrap"
        >
          <Play className="w-3.5 h-3.5" />
          <span>Start All Five</span>
        </button>
        <button
          type="button"
          disabled={busyKey !== null}
          onClick={() => handleBulk('pause_all')}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 font-medium text-[#14213D] bg-[#F4EDE0] border border-[#14213D]/30 rounded hover:bg-[#FF6B5B]/12 hover:border-[#FF6B5B] whitespace-nowrap"
        >
          <Pause className="w-3.5 h-3.5" />
          <span>Pause All</span>
        </button>
        <button
          type="button"
          disabled={busyKey !== null}
          onClick={() => handleBulk('clear_faults')}
          className="px-3 py-1.5 font-medium text-[#14213D] bg-[#F4EDE0] border border-[#14213D]/30 rounded hover:bg-[#FF6B5B]/12 hover:border-[#FF6B5B] whitespace-nowrap"
        >
          Clear All Fault Injections
        </button>
        <button
          type="button"
          disabled={busyKey !== null}
          onClick={() => handleBulk('reset_all')}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 font-medium text-[#14213D]/78 bg-[#F4EDE0] border border-[#14213D]/30 rounded hover:text-[#14213D] whitespace-nowrap"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          <span>Reset Defaults</span>
        </button>

        <div className="flex items-center gap-2 ml-auto">
          <label htmlFor="global-interval" className="text-[#14213D]/65">Sampling interval</label>
          <select
            id="global-interval"
            value={intervalDraft}
            onChange={(e) => handleGlobalInterval(Number(e.target.value))}
            className="px-2.5 py-1.5 bg-[#F4EDE0] border border-[#14213D]/30 rounded font-mono tabular-nums text-[#14213D]"
          >
            <option value={15}>15 min</option>
            <option value={30}>30 min</option>
            <option value={60}>60 min (hourly)</option>
          </select>
        </div>
      </div>

      {/* Five Independent Virtual Sensor Panels */}
      <div className="space-y-4">
        {snapshot.sensors.map((cfg) => {
          const d = drafts[cfg.zoneId] ?? cfg;
          const latest = snapshot.latestByZone[cfg.zoneId];
          const moduleFile = `virtual_sensors/${cfg.zoneId}_sensor.py`;
          return (
            <section key={cfg.sensorId} className="bg-[#F4EDE0] border border-[#14213D]/22 rounded-md">
              <div className="px-5 py-3.5 border-b border-[#14213D]/14 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="text-xs font-mono text-[#14213D]/65">
                    {cfg.zoneCode} · {cfg.sensorId} · {moduleFile} ·{' '}
                    <span className={cfg.status === 'running' ? 'text-[#14213D] font-medium' : 'text-[#14213D]/65'}>
                      {cfg.status === 'running' ? '● Running' : '◫ Paused'}
                    </span>
                  </p>
                  <h2 className="mt-0.5 text-base font-semibold text-[#14213D]">{cfg.zoneName}</h2>
                  <p className="text-xs text-[#14213D]/65">{cfg.scheduleSummary}</p>
                </div>

                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <button
                    type="button"
                    disabled={busyKey !== null}
                    onClick={() => handleToggle(cfg)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 border border-[#14213D]/30 rounded bg-[#F4EDE0] text-[#14213D] hover:bg-[#FF6B5B]/12 hover:border-[#FF6B5B] whitespace-nowrap"
                  >
                    {cfg.status === 'running' ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                    <span>{cfg.status === 'running' ? 'Pause' : 'Start'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={busyKey !== null}
                    onClick={() => handleEmit(cfg.zoneId)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 border border-[#14213D]/30 rounded bg-[#F4EDE0] text-[#14213D] hover:bg-[#FF6B5B]/12 hover:border-[#FF6B5B] whitespace-nowrap"
                  >
                    <StepForward className="w-3.5 h-3.5" />
                    <span>Emit 1 Tick</span>
                  </button>
                  <button
                    type="button"
                    disabled={busyKey !== null}
                    onClick={() => handleReset(cfg.zoneId)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-[#14213D]/30 rounded bg-[#F4EDE0] text-[#14213D]/78 hover:text-[#14213D] whitespace-nowrap"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Reset</span>
                  </button>
                  <button
                    type="button"
                    disabled={busyKey !== null}
                    onClick={() => handleSave(cfg.zoneId)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 font-medium text-[#F4EDE0] bg-[#14213D] rounded hover:bg-[#14213D]/88 whitespace-nowrap"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>Save</span>
                  </button>
                </div>
              </div>

              <div className="px-5 py-4 grid grid-cols-2 md:grid-cols-4 xl:grid-cols-8 gap-3 text-xs">
                <div>
                  <label className="text-[11px] text-[#14213D]/65 block">Open hour</label>
                  <input
                    type="number"
                    min={0}
                    max={22}
                    value={d.operatingStartHour}
                    onChange={(e) => updateDraft(cfg.zoneId, { operatingStartHour: Number(e.target.value) })}
                    className="mt-1 w-full px-2 py-1.5 font-mono tabular-nums border border-[#14213D]/30 rounded"
                  />
                </div>
                <div>
                  <label className="text-[11px] text-[#14213D]/65 block">Close hour</label>
                  <input
                    type="number"
                    min={1}
                    max={24}
                    value={d.operatingEndHour}
                    onChange={(e) => updateDraft(cfg.zoneId, { operatingEndHour: Number(e.target.value) })}
                    className="mt-1 w-full px-2 py-1.5 font-mono tabular-nums border border-[#14213D]/30 rounded"
                  />
                </div>
                <div>
                  <label className="text-[11px] text-[#14213D]/65 block">Interval (min)</label>
                  <input
                    type="number"
                    min={5}
                    max={60}
                    step={5}
                    value={d.samplingIntervalMinutes}
                    onChange={(e) => updateDraft(cfg.zoneId, { samplingIntervalMinutes: Number(e.target.value) })}
                    className="mt-1 w-full px-2 py-1.5 font-mono tabular-nums border border-[#14213D]/30 rounded"
                  />
                </div>
                <div>
                  <label className="text-[11px] text-[#14213D]/65 block">Peak occupancy</label>
                  <input
                    type="number"
                    min={5}
                    max={400}
                    value={d.peakOccupancy}
                    onChange={(e) => updateDraft(cfg.zoneId, { peakOccupancy: Number(e.target.value) })}
                    className="mt-1 w-full px-2 py-1.5 font-mono tabular-nums border border-[#14213D]/30 rounded"
                  />
                </div>
                <div>
                  <label className="text-[11px] text-[#14213D]/65 block">Base kWh</label>
                  <input
                    type="number"
                    min={0.1}
                    max={30}
                    step={0.1}
                    value={d.baseElectricityKwh}
                    onChange={(e) => updateDraft(cfg.zoneId, { baseElectricityKwh: Number(e.target.value) })}
                    className="mt-1 w-full px-2 py-1.5 font-mono tabular-nums border border-[#14213D]/30 rounded"
                  />
                </div>
                <div>
                  <label className="text-[11px] text-[#14213D]/65 block">Base water (L)</label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    step={0.2}
                    value={d.baseWaterLitres}
                    onChange={(e) => updateDraft(cfg.zoneId, { baseWaterLitres: Number(e.target.value) })}
                    className="mt-1 w-full px-2 py-1.5 font-mono tabular-nums border border-[#14213D]/30 rounded"
                  />
                </div>
                <div>
                  <label className="text-[11px] text-[#14213D]/65 block">Day override</label>
                  <select
                    value={d.dayTypeOverride}
                    onChange={(e) => updateDraft(cfg.zoneId, { dayTypeOverride: e.target.value as DayType | 'auto' })}
                    className="mt-1 w-full px-2 py-1.5 bg-[#F4EDE0] border border-[#14213D]/30 rounded"
                  >
                    <option value="auto">Auto</option>
                    <option value="weekday">Weekday</option>
                    <option value="weekend">Weekend</option>
                    <option value="holiday">Holiday</option>
                  </select>
                </div>
                <div>
                  <label className="text-[11px] text-[#14213D]/65 block">PRNG seed</label>
                  <input
                    type="number"
                    min={1}
                    value={d.seed}
                    onChange={(e) => updateDraft(cfg.zoneId, { seed: Number(e.target.value) })}
                    className="mt-1 w-full px-2 py-1.5 font-mono tabular-nums border border-[#14213D]/30 rounded"
                  />
                </div>
              </div>

              <div className="px-5 py-2.5 bg-[#14213D]/[0.04] border-t border-[#14213D]/14 flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="flex items-center gap-2">
                  <span className="text-[#14213D]/65">Fault scenario:</span>
                  <select
                    aria-label={`Fault scenario for ${cfg.zoneName}`}
                    value={d.activeFault}
                    onChange={(e) => updateDraft(cfg.zoneId, { activeFault: e.target.value as ScenarioFaultType })}
                    className="px-2.5 py-1 bg-[#F4EDE0] border border-[#14213D]/30 rounded text-xs text-[#14213D]"
                  >
                    {FAULT_OPTIONS_BY_ZONE[cfg.zoneId].map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="font-mono tabular-nums text-[11px] text-[#14213D]/78">
                  {latest ? (
                    <>
                      Last SIMULATED ({formatShortUtc(latest.timestamp)}): <span className="text-[#14213D]">{formatNum(latest.electricityKwh, 2)} kWh</span> ·{' '}
                      <span className="text-[#14213D]">{formatNum(latest.waterLitres, 1)} L</span> · occ {latest.occupancy} · {latest.operatingStatus}
                    </>
                  ) : (
                    'No readings emitted yet'
                  )}
                </div>
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
