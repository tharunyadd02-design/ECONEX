import type { DataSource, SeverityLevel } from '../../shared/types.ts';

export function formatUtcTimestamp(iso: string): string {
  if (!iso || iso.length < 16) return iso || '—';
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

export function formatShortUtc(iso: string): string {
  if (!iso || iso.length < 16) return iso || '—';
  return `${iso.slice(5, 10)} ${iso.slice(11, 16)}`;
}

export function formatNum(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return value.toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

export function formatSourceTag(source: DataSource | 'predicted' | string): string {
  if (source === 'simulation') return 'SIMULATED';
  if (source === 'imported') return 'IMPORTED';
  if (source === 'measured') return 'MEASURED';
  if (source === 'predicted') return 'PREDICTED';
  return String(source).toUpperCase();
}

export function severityDisplay(severity: SeverityLevel): { glyph: string; label: string; colorClass: string } {
  if (severity === 'critical') {
    return { glyph: '✖', label: 'Critical', colorClass: 'text-[#14213D] underline decoration-[#FF6B5B] decoration-2 underline-offset-2' };
  }
  if (severity === 'high') {
    return { glyph: '▲', label: 'High', colorClass: 'text-[#14213D]' };
  }
  return { glyph: '◆', label: 'Moderate', colorClass: 'text-[#14213D]/75' };
}

export function confidenceDisplay(level: 'low' | 'moderate' | 'high'): { glyph: string; label: string; colorClass: string } {
  if (level === 'high') return { glyph: '✖', label: 'High confidence', colorClass: 'text-[#14213D] underline decoration-[#FF6B5B] decoration-2 underline-offset-2' };
  if (level === 'moderate') return { glyph: '▲', label: 'Moderate confidence', colorClass: 'text-[#14213D]' };
  return { glyph: '◆', label: 'Low confidence', colorClass: 'text-[#14213D]/75' };
}

export function formatDisposition(value: string): string {
  switch (value) {
    case 'open':
      return 'Open';
    case 'reviewed':
      return 'Reviewed';
    case 'inspection_flagged':
      return 'Inspection flagged';
    case 'dismissed_expected':
      return 'Dismissed (expected)';
    case 'inspection_scheduled':
      return 'Inspection scheduled';
    case 'resolved':
      return 'Resolved';
    default:
      return value;
  }
}

export function triggerFileDownload(url: string, filename: string): void {
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener noreferrer';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}
