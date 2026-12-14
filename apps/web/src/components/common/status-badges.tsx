import { CheckCircle2, CircleDashed, CircleSlash, XCircle, AlertCircle } from 'lucide-react';
import type { ModelStatus, ProviderHealth, UsageStatus } from '@xy/shared';
import { Badge } from '@xy/ui/components/badge';

export function HealthBadge({ status }: { status: ProviderHealth }) {
  switch (status) {
    case 'HEALTHY':
      return (
        <Badge variant="success">
          <CheckCircle2 /> Healthy
        </Badge>
      );
    case 'DEGRADED':
      return (
        <Badge variant="warning">
          <AlertCircle /> Degraded
        </Badge>
      );
    case 'DOWN':
      return (
        <Badge variant="destructive">
          <XCircle /> Down
        </Badge>
      );
    default:
      return (
        <Badge variant="muted">
          <CircleDashed /> Unknown
        </Badge>
      );
  }
}

export function ModelStatusBadge({ status }: { status: ModelStatus }) {
  if (status === 'AVAILABLE') return <Badge variant="success">Available</Badge>;
  if (status === 'NOT_INSTALLED')
    return (
      <Badge variant="warning">
        <CircleSlash /> Not installed
      </Badge>
    );
  return <Badge variant="destructive">Unavailable</Badge>;
}

export function UsageStatusBadge({ status }: { status: UsageStatus }) {
  if (status === 'SUCCEEDED') return <Badge variant="success">Succeeded</Badge>;
  if (status === 'CANCELLED') return <Badge variant="muted">Cancelled</Badge>;
  return <Badge variant="destructive">Failed</Badge>;
}

export function DataLocationBadge({ selfHosted }: { selfHosted: boolean }) {
  return selfHosted ? (
    <Badge variant="accent" title="Requests stay on infrastructure you control">
      Self-hosted
    </Badge>
  ) : (
    <Badge variant="outline" title="Requests are sent to an external provider">
      External
    </Badge>
  );
}
