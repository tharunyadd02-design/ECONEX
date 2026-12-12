import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import type { ReportSummaryPayload } from './api.ts';
import { formatDisposition, formatNum, formatSourceTag, formatUtcTimestamp } from './format.ts';

function addHeaderBanner(doc: jsPDF, title: string, subtitle: string, report: ReportSummaryPayload): number {
  doc.setFillColor(20, 33, 61);
  doc.rect(0, 0, 210, 31, 'F');
  doc.setFillColor(255, 107, 91);
  doc.rect(0, 29.8, 210, 1.2, 'F');

  doc.setTextColor(244, 237, 224);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.text('ECONEX – Intelligent Campus Resource & Sustainability System', 14, 10.8);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.setTextColor(255, 107, 91);
  doc.text('Sense. Analyse. Predict. Sustain.', 14, 15.8);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(244, 237, 224);
  doc.text(`${title}  |  ${subtitle}`, 14, 22);
  doc.setFontSize(7.6);
  doc.text(`Generated: ${formatUtcTimestamp(report.generatedAt)}   |   Window: ${formatUtcTimestamp(report.windowStart)} to ${formatUtcTimestamp(report.windowEnd)}`, 14, 27.2);

  doc.setTextColor(20, 33, 61);
  doc.setFillColor(244, 237, 224);
  doc.rect(14, 34.5, 182, 15, 'F');
  doc.setFontSize(7.8);
  doc.setFont('helvetica', 'bold');
  doc.text('DATA PROVENANCE MANIFEST (READ BEFORE INTERPRETING):', 17, 39.7);
  doc.setFont('helvetica', 'normal');
  const provLine = `SIMULATED: ${report.provenance.simulated} rows   |   IMPORTED: ${report.provenance.imported} rows   |   MEASURED (verified): ${report.provenance.measured} rows`;
  doc.text(provLine, 17, 43.9);
  doc.text('Virtual sensor values are SIMULATED. Forecasts are PREDICTED. Cost, water waste, and CO2e figures are non-certified ESTIMATES.', 17, 47.7);

  return 55.5;
}

export function exportSummaryPdf(report: ReportSummaryPayload): void {
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const periodLabel = report.period === 'daily' ? 'Daily Report (Last 24 Hours)' : report.period === 'weekly' ? 'Weekly Report (Last 7 Days)' : 'Full Archive Summary';
  doc.setProperties({
    title: `ECONEX – ${periodLabel}`,
    subject: 'Sense. Analyse. Predict. Sustain.',
    creator: 'ECONEX – Intelligent Campus Resource & Sustainability System',
  });
  let y = addHeaderBanner(doc, periodLabel, 'Five-Zone Resource & Sustainability Summary', report);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.text('1. Campus Zone Comparison', 14, y);
  y += 3;

  autoTable(doc, {
    startY: y,
    head: [['Code', 'Zone', 'Readings', 'Electricity (kWh)', 'Water (L)', 'kWh / Occ', 'L / Occ', 'Anomalies', 'Green Score*']],
    body: report.zoneSummary.map((z) => [
      z.zoneCode,
      z.zoneName,
      String(z.readingCount),
      formatNum(z.totalElectricityKwh, 2),
      formatNum(z.totalWaterLitres, 1),
      z.kwhPerOccupant !== null ? formatNum(z.kwhPerOccupant, 3) : 'N/A',
      z.litresPerOccupant !== null ? formatNum(z.litresPerOccupant, 2) : 'N/A',
      String(z.anomalyCount),
      `${formatNum(z.greenScore, 1)} / 100`,
    ]),
    styles: { fontSize: 8, cellPadding: 2, textColor: [20, 33, 61] },
    alternateRowStyles: { fillColor: [244, 237, 224] },
    headStyles: { fillColor: [20, 33, 61], textColor: [244, 237, 224] },
    margin: { left: 14, right: 14 },
  });

  y = (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? y + 40;
  y += 8;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.text('2. Machine Learning Models & Synthetic Benchmark Evaluation', 14, y);
  y += 3;

  autoTable(doc, {
    startY: y,
    head: [['Resource', 'Algorithm', 'Version', 'Train Rows', 'Flagged', 'Precision*', 'Recall*', 'F1*']],
    body: report.models.map((m) => {
      const ev = m.resourceType === 'electricity' ? report.evaluation.electricity : report.evaluation.water;
      return [
        m.resourceType,
        m.algorithm === 'isolation_forest' ? 'Isolation Forest' : 'Statistical Fallback',
        m.version,
        String(m.trainingSampleCount),
        String(m.anomalyCount),
        ev.precision.toFixed(3),
        ev.recall.toFixed(3),
        ev.f1Score.toFixed(3),
      ];
    }),
    styles: { fontSize: 8, cellPadding: 2, textColor: [20, 33, 61] },
    alternateRowStyles: { fillColor: [244, 237, 224] },
    headStyles: { fillColor: [20, 33, 61], textColor: [244, 237, 224] },
    margin: { left: 14, right: 14 },
  });

  y = (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? y + 30;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.2);
  doc.setTextColor(20, 33, 61);
  doc.text(`*Precision, recall, and F1 are evaluated on a seeded 72-hour synthetic labelled benchmark (seed ${report.evaluation.seed}), not physical meter ground truth.`, 14, y + 4);
  doc.setTextColor(20, 33, 61);
  y += 10;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.text('3. UN SDG Alignment Snapshot (Educational Estimate — Not Certified)', 14, y);
  y += 3;

  autoTable(doc, {
    startY: y,
    head: [['SDG', 'Relevant Metric', 'Detected Issue', 'Recommended Action', 'Estimated Improvement']],
    body: report.sustainability.sdgs.map((s) => [
      `SDG ${s.goalNumber}\n${s.title}`,
      `${s.metricLabel}:\n${s.metricValue}`,
      s.detectedProblem,
      s.recommendedAction,
      s.estimatedImprovement,
    ]),
    styles: { fontSize: 7.4, cellPadding: 2, textColor: [20, 33, 61] },
    alternateRowStyles: { fillColor: [244, 237, 224] },
    headStyles: { fillColor: [255, 107, 91], textColor: [20, 33, 61] },
    margin: { left: 14, right: 14 },
  });

  doc.save(`econex_${report.period}_summary_report.pdf`);
}

export function exportInvestigationPdf(report: ReportSummaryPayload): void {
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  doc.setProperties({
    title: 'ECONEX – Anomaly & Possible Leakage Investigation Evidence',
    subject: 'Sense. Analyse. Predict. Sustain.',
    creator: 'ECONEX – Intelligent Campus Resource & Sustainability System',
  });
  let y = addHeaderBanner(doc, 'Anomaly & Possible Leakage Investigation Evidence', 'Explainable AI Dossier', report);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.text('1. Possible Water Leakage Investigations (Not Confirmed Physical Leaks)', 14, y);
  y += 3;

  if (report.leakages.length === 0) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.text('No persistent suspicious water-flow patterns are recorded in the current SQLite archive.', 14, y + 5);
    y += 12;
  } else {
    autoTable(doc, {
      startY: y,
      head: [['Label', 'Branch / Scope', 'Window (UTC)', 'Obs / Exp (L)', 'Est. Waste (L)', 'Confidence', 'Status']],
      body: report.leakages.map((l) => [
        l.label,
        `${l.affectedZoneNames.join(' + ')}\n${l.waterBranch}`,
        `${l.startTimestamp.slice(5, 16)}\nto ${l.endTimestamp.slice(5, 16)}`,
        `${formatNum(l.observedTotalLitres, 1)} / ${formatNum(l.expectedTotalLitres, 1)}`,
        formatNum(l.estimatedWastedLitres, 1),
        `${l.confidenceLevel.toUpperCase()} (${Math.round(l.confidenceScore * 100)}%)`,
        formatDisposition(l.status),
      ]),
      styles: { fontSize: 7.4, cellPadding: 2, textColor: [20, 33, 61] },
      alternateRowStyles: { fillColor: [244, 237, 224] },
      headStyles: { fillColor: [20, 33, 61], textColor: [244, 237, 224] },
      margin: { left: 14, right: 14 },
    });
    y = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? y + 32) + 8;
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.text('2. Flagged Anomaly Events & Root-Cause Summaries (Top 20)', 14, y);
  y += 3;

  autoTable(doc, {
    startY: y,
    head: [['Time (UTC)', 'Zone', 'Res.', 'Obs / Exp', 'Score', 'Severity', 'Source', 'Fingerprint & Top Hypothesis (Unconfirmed)']],
    body: report.topAnomalies.slice(0, 20).map((a) => [
      a.timestamp.slice(5, 16),
      a.zoneName,
      a.resourceType === 'electricity' ? 'Elec.' : 'Water',
      `${a.observedValue} / ${a.expectedValue} ${a.unit}`,
      a.anomalyScore.toFixed(3),
      a.severity.toUpperCase(),
      formatSourceTag(a.dataSource),
      `${a.wasteFingerprint}\nHypothesis: ${a.hypotheses[0] ?? 'Inspect locally.'}`,
    ]),
    styles: { fontSize: 7.0, cellPadding: 1.8, textColor: [20, 33, 61] },
    alternateRowStyles: { fillColor: [244, 237, 224] },
    headStyles: { fillColor: [255, 107, 91], textColor: [20, 33, 61] },
    columnStyles: { 7: { cellWidth: 62 } },
    margin: { left: 14, right: 14 },
  });

  doc.save(`econex_investigation_evidence_${report.period}.pdf`);
}
