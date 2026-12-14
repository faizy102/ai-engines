'use client';
import { BarChart3, Table2 } from 'lucide-react';
import { useState } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Button } from '@xy/ui/components/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@xy/ui/components/table';

export interface Series {
  key: string;
  label: string;
  /** A CSS color, normally var(--chart-1|2) for categories or var(--destructive) for failures. */
  color: string;
}

export type Point = { bucket: string } & Record<string, number | string | null>;

type Kind = 'area' | 'bar' | 'line';

function bucketLabel(iso: string, interval: 'hour' | 'day') {
  const d = new Date(iso);
  return interval === 'hour'
    ? d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function ChartTooltip({
  active,
  payload,
  label,
  series,
  format,
  interval,
}: {
  active?: boolean;
  payload?: ReadonlyArray<{ dataKey?: unknown; value?: unknown }>;
  label?: unknown;
  series: Series[];
  format: (v: number | null) => string;
  interval: 'hour' | 'day';
}) {
  if (!active || !payload?.length) return null;
  return (
    <div className="min-w-36 rounded-md border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md">
      <p className="mb-1.5 font-medium">
        {typeof label === 'string'
          ? new Date(label).toLocaleString(undefined, interval === 'hour' ? { dateStyle: 'medium', timeStyle: 'short' } : { dateStyle: 'medium' })
          : ''}
      </p>
      {series.map((s) => {
        const entry = payload.find((p) => p.dataKey === s.key);
        const v = entry?.value;
        return (
          <div key={s.key} className="flex items-center justify-between gap-4 py-0.5">
            <span className="flex items-center gap-1.5 text-muted-foreground">
              <span className="size-2 rounded-full" style={{ background: s.color }} aria-hidden />
              {s.label}
            </span>
            <span className="font-medium tabular-nums">{format(typeof v === 'number' ? v : null)}</span>
          </div>
        );
      })}
    </div>
  );
}

export function Legend({ series }: { series: Series[] }) {
  if (series.length < 2) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {series.map((s) => (
        <span key={s.key} className="flex items-center gap-1.5">
          <span className="h-2 w-3 rounded-sm" style={{ background: s.color }} aria-hidden />
          {s.label}
        </span>
      ))}
    </div>
  );
}

/**
 * Single-y-axis time series. Each chart plots one unit (counts, tokens or milliseconds);
 * different units get separate charts, never a second axis.
 */
export function TimeSeriesChart({
  title,
  description,
  data,
  series,
  kind = 'area',
  interval,
  format = (v) => (v == null ? '—' : v.toLocaleString()),
  axisFormat,
  height = 220,
  stacked = false,
  emptyText = 'No requests in this period.',
}: {
  title: string;
  description?: string;
  data: Point[];
  series: Series[];
  kind?: Kind;
  interval: 'hour' | 'day';
  format?: (v: number | null) => string;
  axisFormat?: (v: number) => string;
  height?: number;
  stacked?: boolean;
  emptyText?: string;
}) {
  const [asTable, setAsTable] = useState(false);
  const hasData = data.some((d) => series.some((s) => typeof d[s.key] === 'number' && (d[s.key] as number) > 0));

  const axisProps = {
    tickLine: false,
    axisLine: false,
    fontSize: 11,
    stroke: 'var(--muted-foreground)',
  } as const;

  const common = (
    <>
      <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
      <XAxis
        dataKey="bucket"
        {...axisProps}
        tickFormatter={(v: string) => bucketLabel(v, interval)}
        minTickGap={24}
      />
      <YAxis {...axisProps} width={44} tickFormatter={axisFormat ?? ((v: number) => v.toLocaleString())} allowDecimals={false} />
      <Tooltip
        cursor={kind === 'bar' ? { fill: 'var(--muted)', opacity: 0.6 } : { stroke: 'var(--border)', strokeWidth: 1 }}
        content={(props) => (
          <ChartTooltip
            active={props.active}
            payload={props.payload as ReadonlyArray<{ dataKey?: unknown; value?: unknown }> | undefined}
            label={props.label}
            series={series}
            format={format}
            interval={interval}
          />
        )}
      />
    </>
  );

  return (
    <div className="rounded-lg border bg-card p-4 shadow-xs">
      <div className="mb-3 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold">{title}</h3>
          {description && <p className="text-xs text-muted-foreground">{description}</p>}
        </div>
        <div className="flex shrink-0 items-center gap-3">
          <Legend series={series} />
          <Button
            variant="ghost"
            size="icon-xs"
            onClick={() => setAsTable((t) => !t)}
            aria-label={asTable ? 'Show chart' : 'Show as table'}
            title={asTable ? 'Show chart' : 'Show as table'}
          >
            {asTable ? <BarChart3 /> : <Table2 />}
          </Button>
        </div>
      </div>
      {asTable ? (
        <div className="max-h-64 overflow-y-auto rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Time</TableHead>
                {series.map((s) => (
                  <TableHead key={s.key} className="text-right">
                    {s.label}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.map((d) => (
                <TableRow key={d.bucket}>
                  <TableCell className="text-xs">{bucketLabel(d.bucket, interval)}</TableCell>
                  {series.map((s) => (
                    <TableCell key={s.key} className="text-right text-xs tabular-nums">
                      {format(typeof d[s.key] === 'number' ? (d[s.key] as number) : null)}
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : !hasData ? (
        <div className="flex items-center justify-center text-sm text-muted-foreground" style={{ height }}>
          {emptyText}
        </div>
      ) : (
        <div style={{ height }} role="img" aria-label={`${title} chart`}>
          <ResponsiveContainer width="100%" height="100%">
            {kind === 'bar' ? (
              <BarChart data={data} barCategoryGap="20%">
                {common}
                {series.map((s, i) => (
                  <Bar
                    key={s.key}
                    dataKey={s.key}
                    name={s.label}
                    fill={s.color}
                    stackId={stacked ? 'stack' : undefined}
                    radius={stacked ? (i === series.length - 1 ? [4, 4, 0, 0] : [0, 0, 0, 0]) : [4, 4, 0, 0]}
                    stroke="var(--card)"
                    strokeWidth={stacked ? 2 : 0}
                    maxBarSize={28}
                    isAnimationActive={false}
                  />
                ))}
              </BarChart>
            ) : kind === 'line' ? (
              <LineChart data={data}>
                {common}
                {series.map((s) => (
                  <Line
                    key={s.key}
                    dataKey={s.key}
                    name={s.label}
                    stroke={s.color}
                    strokeWidth={2}
                    dot={false}
                    activeDot={{ r: 4, strokeWidth: 2, stroke: 'var(--card)' }}
                    connectNulls
                    isAnimationActive={false}
                  />
                ))}
              </LineChart>
            ) : (
              <AreaChart data={data}>
                {common}
                {series.map((s) => (
                  <Area
                    key={s.key}
                    dataKey={s.key}
                    name={s.label}
                    stroke={s.color}
                    fill={s.color}
                    fillOpacity={0.12}
                    strokeWidth={2}
                    stackId={stacked ? 'stack' : undefined}
                    activeDot={{ r: 4, strokeWidth: 2, stroke: 'var(--card)' }}
                    isAnimationActive={false}
                  />
                ))}
              </AreaChart>
            )}
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}
