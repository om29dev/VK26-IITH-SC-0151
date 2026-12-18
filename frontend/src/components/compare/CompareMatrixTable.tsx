import React from 'react';

export interface ComparisonCell {
  /** Already formatted, e.g. "12.0 cm", "Tilted" or "Not Connected" */
  text: string;
  value?: number | null;
  hazard?: boolean;
}

export interface ComparisonMetricRow {
  key: string;
  label: string;
  unit: string;
  a: ComparisonCell;
  b: ComparisonCell;
}

interface CompareMatrixTableProps {
  titleA: string;
  titleB: string;
  rows: ComparisonMetricRow[];
}

const difference = ({ a, b, unit }: ComparisonMetricRow) => {
  if (typeof a.value !== 'number' || typeof b.value !== 'number') return null;
  const diff = a.value - b.value;
  return `${diff > 0 ? '+' : ''}${diff.toFixed(2)}${unit === '°' ? '' : ' '}${unit}`.trim();
};

const summary = (row: ComparisonMetricRow) => {
  const numeric = difference(row);
  if (numeric) return numeric;
  const readable = (cell: ComparisonCell) => cell.text !== 'Not Connected' && cell.text !== 'No data';
  if (!readable(row.a) || !readable(row.b)) return 'No data';
  return row.a.text === row.b.text ? 'Same' : 'Different';
};

const Cell: React.FC<{ cell: ComparisonCell }> = ({ cell }) => (
  <td className={cell.hazard ? 'nk-hazard-text' : cell.text === 'Not Connected' || cell.text === 'No data' ? 'nk-muted' : undefined}>{cell.text}</td>
);

export const CompareMatrixTable: React.FC<CompareMatrixTableProps> = ({ titleA, titleB, rows }) => (
  <div className="nk-card nk-table-wrap">
    <table className="nk-table" aria-label="Latest readings side by side">
      <thead>
        <tr>
          <th>Reading</th>
          <th>{titleA}</th>
          <th>{titleB}</th>
          <th>Difference</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.key}>
            <td style={{ fontWeight: 600 }}>{row.label}</td>
            <Cell cell={row.a} />
            <Cell cell={row.b} />
            <td className="nk-muted">{summary(row)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  </div>
);
