import { AlertCircle, AlertTriangle, Ban, CheckCircle2, CircleDashed, Clock, Info, Loader2, ShieldAlert, ShieldCheck, ShieldQuestion, XCircle } from 'lucide-react';
import type { MtModelStatus, TranslationJobStatus, TranslationUnitStatus } from '@xy/shared';
import { Badge } from '@xy/ui/components/badge';
import { JOB_STATUS_LABELS, UNIT_STATUS_LABELS } from '@/lib/translation';

export function JobStatusBadge({ status }: { status: TranslationJobStatus }) {
  const label = JOB_STATUS_LABELS[status];
  switch (status) {
    case 'COMPLETED':
      return (
        <Badge variant="success">
          <CheckCircle2 /> {label}
        </Badge>
      );
    case 'PARTIAL':
      return (
        <Badge variant="warning">
          <AlertCircle /> {label}
        </Badge>
      );
    case 'FAILED':
      return (
        <Badge variant="destructive">
          <XCircle /> {label}
        </Badge>
      );
    case 'CANCELLED':
      return (
        <Badge variant="muted">
          <Ban /> {label}
        </Badge>
      );
    case 'RUNNING':
      return (
        <Badge variant="accent">
          <Loader2 className="animate-spin" /> {label}
        </Badge>
      );
    default:
      return (
        <Badge variant="muted">
          <Clock /> {label}
        </Badge>
      );
  }
}

export function UnitStatusBadge({ status }: { status: TranslationUnitStatus }) {
  const label = UNIT_STATUS_LABELS[status];
  if (status === 'DONE') return <Badge variant="success">{label}</Badge>;
  if (status === 'FAILED') return <Badge variant="destructive">{label}</Badge>;
  if (status === 'CANCELLED') return <Badge variant="muted">{label}</Badge>;
  return (
    <Badge variant="muted">
      <CircleDashed /> {label}
    </Badge>
  );
}

export function SegmentStatusBadge({ status }: { status: 'ok' | 'failed' }) {
  return status === 'ok' ? (
    <Badge variant="success">
      <CheckCircle2 /> OK
    </Badge>
  ) : (
    <Badge variant="destructive">
      <XCircle /> Failed
    </Badge>
  );
}

export function MtModelStatusBadge({ status }: { status: MtModelStatus }) {
  switch (status) {
    case 'INSTALLED':
      return <Badge variant="success">Installed</Badge>;
    case 'INSTALLING':
      return (
        <Badge variant="accent">
          <Loader2 className="animate-spin" /> Installing
        </Badge>
      );
    case 'FAILED':
      return (
        <Badge variant="destructive">
          <XCircle /> Failed
        </Badge>
      );
    default:
      return (
        <Badge variant="warning">
          <AlertTriangle /> Missing
        </Badge>
      );
  }
}

/** Commercial-use status of a model license. `false` is a blocking condition, never color-only. */
export function CommercialUseBadge({ commercialUse }: { commercialUse: boolean | null }) {
  if (commercialUse === true)
    return (
      <Badge variant="success" title="The license allows commercial use">
        <ShieldCheck /> Commercial OK
      </Badge>
    );
  if (commercialUse === false)
    return (
      <Badge variant="destructive" title="The license does not allow commercial use">
        <ShieldAlert /> Non-commercial
      </Badge>
    );
  return (
    <Badge variant="warning" title="Commercial use is not known; review the license">
      <ShieldQuestion /> Unknown terms
    </Badge>
  );
}

export function EngineTypeBadge({ engine }: { engine: 'mt' | 'llm' | 'MT' | 'LLM' | 'auto' | null }) {
  if (!engine) return <span className="text-muted-foreground">—</span>;
  const e = engine.toLowerCase();
  if (e === 'llm')
    return (
      <Badge variant="accent" title="Large language model">
        LLM
      </Badge>
    );
  if (e === 'auto')
    return (
      <Badge variant="outline" title="Routing chooses the engine">
        Auto
      </Badge>
    );
  return (
    <Badge variant="secondary" title="Machine translation model">
      MT
    </Badge>
  );
}

const SEVERITY_VARIANT = {
  error: 'destructive',
  critical: 'destructive',
  warning: 'warning',
  major: 'warning',
  info: 'muted',
  minor: 'muted',
} as const;

export function SeverityBadge({ severity }: { severity: string }) {
  const variant = SEVERITY_VARIANT[severity as keyof typeof SEVERITY_VARIANT] ?? 'muted';
  const Icon = variant === 'destructive' ? XCircle : variant === 'warning' ? AlertTriangle : Info;
  return (
    <Badge variant={variant} className="capitalize">
      <Icon /> {severity}
    </Badge>
  );
}
